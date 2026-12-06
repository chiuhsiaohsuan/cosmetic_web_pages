import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

export type PromotionKind = 'percent_off' | 'sale_price' | 'threshold' | 'bonus_points';
export type PromotionStatus = 'scheduled' | 'active' | 'ended' | 'disabled';
export interface PromotionTarget { type: 'division' | 'category' | 'family'; id: string; }
export interface PromotionPrice { skuId: string; price: number; }
/** What the admin edits (and the API stores). Money is in whole NT$; times are ISO strings. */
export interface PromotionInput {
  name: string;
  kind: PromotionKind;
  scope?: 'all' | 'targets';
  /** 'members' = 會員限定 (guest buyers do not get it). Bonus points are always members only. */
  audience?: 'all' | 'members';
  percentOffBps?: number | null;
  minAmount?: number | null;
  discountAmount?: number | null;
  freeShipping?: boolean;
  bonusPoints?: number | null;
  pointsMultiplier?: number | null;
  badgeText?: string;
  bannerText?: string;
  sideTitle?: string;
  sideText?: string;
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  targets?: PromotionTarget[];
  prices?: PromotionPrice[];
}
export interface Promotion extends Required<Omit<PromotionInput, 'targets' | 'prices'>> {
  id: string;
  status: PromotionStatus;
  version: string;
  updatedAt: string;
  targets: PromotionTarget[];
  prices: PromotionPrice[];
}
export interface PreviewRow {
  familyId: string; familyName: string; skuId: string; code: string; label: string;
  regularPrice: string; memberPrice: string | null; promotionPrice: string;
}
export interface PromotionPreview { total: number; rows: PreviewRow[]; overlaps: { id: string; name: string }[]; }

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
};
export const STATUS_LABEL: Record<PromotionStatus, string> = { scheduled: '排程中', active: '進行中', ended: '已結束', disabled: '已停用' };

const money = (n: number) => 'NT$ ' + n.toLocaleString('en-US');
/** One-line summary for the list, e.g. 「全館 85 折」「滿 NT$ 3,000 折 NT$ 300・免運」. */
export function summary(p: Promotion): string {
  const text = body(p);
  return p.audience === 'members' && p.kind !== 'bonus_points' ? `會員限定・${text}` : text;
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
  }
}
