import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

export type PromotionKind = 'percent_off' | 'sale_price' | 'threshold' | 'bonus_points' | 'mix_match' | 'bundle' | 'gift' | 'addon';
export type PromotionStatus = 'scheduled' | 'active' | 'ended' | 'disabled';
/** tag: 商品標籤 (搭配優惠 only, schema 059). */
export interface PromotionTarget { type: 'division' | 'category' | 'family' | 'tag'; id: string; }
export interface PromotionPrice { skuId: string; price: number; }
/** 組合價: one option of the set and how many of it. */
export interface BundleItem { skuId: string; quantity: number; }
/** As the admin API returns it: with the option's name and current prices. */
/** 分區搭配 (065): one 區 of a 搭配優惠 (A, B, C in order), with its quantity per set and its own range. */
export interface MixZone { quantity: number; targets: PromotionTarget[]; }
export const ZONE_NAMES = ['A 區', 'B 區', 'C 區'];
export interface BundleItemView extends BundleItem { familyName: string; label: string; regularPrice: number | null; memberPrice: number | null; }
/** What the admin edits (and the API stores). Money is in whole NT$; times are ISO strings. */
export interface PromotionInput {
  name: string;
  /** 活動標籤 (064): a 後台-only label such as 開幕慶; empty for none. */
  campaignTag?: string;
  kind: PromotionKind;
  scope?: 'all' | 'targets';
  /** 'members' = 會員限定 (guest buyers do not get it). Bonus points are always members only.
   *  'blue' / 'red' (084) = 藍鑽以上 / 紅鑽會員限定, for 滿額優惠, 贈品 and 加價購 only. */
  audience?: 'all' | 'members' | 'blue' | 'red';
  percentOffBps?: number | null;
  minAmount?: number | null;
  discountAmount?: number | null;
  freeShipping?: boolean;
  bonusPoints?: number | null;
  pointsMultiplier?: number | null;
  /** 搭配優惠: items per set. */
  minQuantity?: number | null;
  /** 搭配優惠 (per set) or 組合價: the price of one set. */
  setPrice?: number | null;
  badgeText?: string;
  bannerText?: string;
  sideTitle?: string;
  sideText?: string;
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  targets?: PromotionTarget[];
  prices?: PromotionPrice[];
  items?: BundleItem[];
  /** 搭配優惠 分區搭配 (065): 2-3 區; empty = one range (targets). */
  zones?: MixZone[];
  /** 滿額贈 (075): the gift (packed by hand), how many per order, and how many are left (null = no limit). */
  giftName?: string | null;
  giftQuantity?: number | null;
  giftStock?: number | null;
  /** 加價購 (075): the option sold at addonPrice, up to addonLimit pieces per order. */
  addonSkuId?: string | null;
  addonPrice?: number | null;
  addonLimit?: number | null;
}
type Extras075 = 'giftName' | 'giftQuantity' | 'giftStock' | 'addonSkuId' | 'addonPrice' | 'addonLimit';
export interface Promotion extends Required<Omit<PromotionInput, 'targets' | 'prices' | 'items' | 'zones' | Extras075>>, Pick<PromotionInput, Extras075> {
  id: string;
  status: PromotionStatus;
  /** 後台 hint: why the storefront cannot show or use this live promotion today (products not on sale); null = fine. */
  notShown?: string | null;
  version: string;
  updatedAt: string;
  targets: PromotionTarget[];
  prices: PromotionPrice[];
  items: BundleItemView[];
  /** Missing before 065. */
  zones?: MixZone[];
  /** 加價購: the add-on option's name and current price. */
  addonSku?: { skuId: string; familyName: string; label: string; regularPrice: number } | null;
}
export interface PreviewRow {
  familyId: string; familyName: string; skuId: string; code: string; label: string;
  regularPrice: string; memberPrice: string | null; promotionPrice: string;
}
/** 搭配優惠 range check (065): per 區 (or the one range) the products on sale now. */
export interface MixCoverage {
  zones: { count: number; names: string[]; discounted: number; membersDiscounted: number }[];
  overlap: string[];
}
export interface PromotionPreview { total: number; rows: PreviewRow[]; overlaps: { id: string; name: string }[]; coverage?: MixCoverage; }

/** 後台 › 行銷活動 API. */
@Injectable({ providedIn: 'root' })
export class PromotionsAdminApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/admin/promotions`;
  list() { return this.http.get<{ items: Promotion[] }>(this.base); }
  create(body: PromotionInput) { return this.http.post<{ item: Promotion }>(this.base, body); }
  update(id: string, body: PromotionInput & { expectedVersion: string }) { return this.http.put<{ item: Promotion }>(`${this.base}/${encodeURIComponent(id)}`, body); }
  setEnabled(id: string, enabled: boolean, expectedVersion: string) {
    return this.http.patch<{ item: Promotion }>(`${this.base}/${encodeURIComponent(id)}/enabled`, { enabled, expectedVersion });
  }
  /** 活動標籤 in use on 行銷活動 and 優惠券 (064), suggested in both editors. */
  campaignTags() { return this.http.get<{ items: string[] }>(`${this.base}/campaign-tags`); }
  /** Deletes a switched-off promotion (064); the record stays for orders and is no longer listed. */
  remove(id: string, version: string) { return this.http.delete<{ deleted: true }>(`${this.base}/${encodeURIComponent(id)}`, { params: { version } }); }
  preview(body: Partial<PromotionInput> & { id?: string }) { return this.http.post<PromotionPreview>(`${this.base}/preview`, body); }
}

// ---------- helpers shared by the admin page and its tests ----------
/** 85 折 ⇄ 1500 (percent off in basis points). 9 折 is entered as 90. */
export const bpsFromZhe = (zhe: number) => (100 - zhe) * 100;
export const zheFromBps = (bps: number) => 100 - bps / 100;
/** 台北時間 'YYYY-MM-DDTHH:mm' (datetime-local) ⇄ ISO. */
export const taipeiInputToIso = (v: string) => `${v}:00+08:00`;
export const isoToTaipeiInput = (iso: string) => new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(0, 16);
export const taipeiText = (iso: string) => isoToTaipeiInput(iso).replace('T', ' ').replace(/-/g, '/');

export const KIND_LABEL: Record<PromotionKind, string> = {
  percent_off: '全館 / 分類折扣',
  sale_price: '指定商品特價',
  threshold: '滿額優惠',
  bonus_points: '點數贈點',
  mix_match: '搭配優惠',
  bundle: '組合價',
  gift: '滿額贈',
  addon: '加價購',
};
export const STATUS_LABEL: Record<PromotionStatus, string> = { scheduled: '排程中', active: '進行中', ended: '已結束', disabled: '已停用' };

const money = (n: number) => 'NT$ ' + n.toLocaleString('en-US');
/** One-line summary for the list, e.g. 「全館 85 折」「滿 NT$ 3,000 折 NT$ 300・免運」. */
export function summary(p: Promotion): string {
  const text = body(p);
  if (p.kind === 'bonus_points') return text;
  const label = { members: '會員限定', blue: '藍鑽以上限定', red: '紅鑽限定' }[p.audience as string];
  return label ? `${label}・${text}` : text;
}
function body(p: Promotion): string {
  switch (p.kind) {
    case 'percent_off': {
      const zhe = zheFromBps(p.percentOffBps ?? 0);
      return `${p.scope === 'all' ? '全館' : `指定 ${p.targets.length} 個範圍`} ${zhe % 10 === 0 ? zhe / 10 : zhe} 折`;
    }
    case 'sale_price': return `${p.prices.length} 個規格特價`;
    case 'threshold':
      return `滿 ${money(p.minAmount ?? 0)} ` + [p.discountAmount ? `折 ${money(p.discountAmount)}` : '', p.freeShipping ? '免運' : ''].filter(Boolean).join('・');
    case 'bonus_points':
      return `${p.minAmount ? `滿 ${money(p.minAmount)} ` : ''}${p.bonusPoints ? `加贈 ${p.bonusPoints.toLocaleString('en-US')} 點` : `點數 ${p.pointsMultiplier} 倍`}`;
    case 'mix_match':
      if (p.zones?.length) return p.zones.map((z, k) => `${ZONE_NAMES[k]} ${z.quantity} 件`).join(' + ') + mixReward(p);
      return `${p.scope === 'all' ? '全館' : `指定 ${p.targets.length} 個範圍`}任選 ${p.minQuantity} 件` + mixReward(p);
    case 'bundle':
      return `${p.items.reduce((n, x) => n + x.quantity, 0)} 件組合價 ${money(p.setPrice ?? 0)}`;
    case 'gift':
      return `滿 ${money(p.minAmount ?? 0)} 送「${p.giftName}」× ${p.giftQuantity ?? 1}` + (p.giftStock == null ? '' : `（剩 ${p.giftStock.toLocaleString('en-US')} 份）`);
    case 'addon':
      return `${p.minAmount ? `滿 ${money(p.minAmount)} ` : ''}加購「${p.addonSku ? p.addonSku.familyName + (p.addonSku.label ? ' ' + p.addonSku.label : '') : '規格 #' + p.addonSkuId}」${money(p.addonPrice ?? 0)}`;
  }
}
/** 搭配優惠 reward text: 「 9 折」「折 NT$ 200」「 NT$ 1,000」. */
export function mixReward(p: { percentOffBps?: number | null; discountAmount?: number | null; setPrice?: number | null }): string {
  if (p.percentOffBps) { const zhe = zheFromBps(p.percentOffBps); return ` ${zhe % 10 === 0 ? zhe / 10 : zhe} 折`; }
  if (p.discountAmount) return `折 ${money(p.discountAmount)}`;
  return ` ${money(p.setPrice ?? 0)}`;
}
