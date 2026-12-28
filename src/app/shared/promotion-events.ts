import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, of, shareReplay } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** A 打折, 特價, 滿額優惠 or 點數贈點 running now, for the 活動專區 page (搭配優惠 come from PromotionCombosApi). */
export interface PromotionEvent {
  id: string; name: string; kind: 'percent_off' | 'sale_price' | 'threshold' | 'bonus_points'; membersOnly: boolean;
  /** 會員等級 (084): 藍鑽以上 / 紅鑽 only. */
  tier?: 'blue' | 'red' | null;
  sideTitle: string; sideText: string; endsAt: string;
  threshold?: { minAmount: number; discountAmount: number; freeShipping: boolean };
  bonus?: { minAmount: number; bonusPoints: number | null; pointsMultiplier: number | null };
  /** 打折: percent off and its range by name (scope 'all' = 全館). */
  percent?: { percentOffBps: number; scope: 'all' | 'targets'; targets: { type: string; id: string; name: string }[] };
  /** 特價: how many products are on a special price, and the first few. */
  sale?: { count: number; families: { id: string; name: string }[] };
}

const okId = (v: unknown) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const amount = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** Drops anything malformed: a broken entry is never shown. */
export function validEvent(x: any): x is PromotionEvent {
  if (!x || !okId(x.id) || typeof x.name !== 'string' || typeof x.membersOnly !== 'boolean' || typeof x.endsAt !== 'string') return false;
  if (x.kind === 'threshold') return !!x.threshold && amount(x.threshold.minAmount) && amount(x.threshold.discountAmount) && typeof x.threshold.freeShipping === 'boolean';
  if (x.kind === 'percent_off') return !!x.percent && Number.isInteger(x.percent.percentOffBps) && x.percent.percentOffBps > 0 && x.percent.percentOffBps < 10000 &&
    ['all', 'targets'].includes(x.percent.scope) && Array.isArray(x.percent.targets) && x.percent.targets.every((t: any) => t && typeof t.name === 'string');
  if (x.kind === 'sale_price') return !!x.sale && Number.isInteger(x.sale.count) && x.sale.count > 0 && Array.isArray(x.sale.families) && x.sale.families.every((f: any) => f && okId(f.id) && typeof f.name === 'string');
  if (x.kind === 'bonus_points') return !!x.bonus && amount(x.bonus.minAmount) && (amount(x.bonus.bonusPoints) || amount(x.bonus.pointsMultiplier));
  return false;
}

const ntd = (n: number) => 'NT$ ' + n.toLocaleString('en-US');
/** 15% off = 「85 折」, 10% off = 「9 折」. */
export function zhe(percentOffBps: number): string {
  const z = (10000 - percentOffBps) / 100;
  return `${z % 10 === 0 ? z / 10 : z} 折`;
}
/** One line: 「全館 85 折」「指定商品 9 折」「3 項商品特價」「滿 NT$ 3,000 折 NT$ 300・免運」「點數 2 倍」「滿 NT$ 2,000 加贈 200 點」. */
export function eventHeadline(e: PromotionEvent): string {
  if (e.percent) return `${e.percent.scope === 'all' ? '全館' : '指定商品'} ${zhe(e.percent.percentOffBps)}`;
  if (e.sale) return `${e.sale.count} 項商品特價`;
  if (e.threshold) {
    const t = e.threshold, parts = [t.discountAmount ? `折 ${ntd(t.discountAmount)}` : '', t.freeShipping ? '免運' : ''].filter(Boolean);
    return `滿 ${ntd(t.minAmount)} ${parts.join('・')}`;
  }
  const b = e.bonus!, reach = b.minAmount ? `滿 ${ntd(b.minAmount)} ` : '';
  return b.pointsMultiplier ? `${reach}點數 ${b.pointsMultiplier} 倍` : `${reach}加贈 ${b.bonusPoints} 點`;
}

@Injectable({ providedIn: 'root' })
export class PromotionEventsApi {
  private readonly http = inject(HttpClient);
  /** Read once per page load; a failure shows nothing (checkout decides on the server). */
  readonly items$ = this.http.get<{ items: unknown[] }>(`${environment.apiUrl}/promotions/events`).pipe(
    map((r) => (Array.isArray(r?.items) ? r.items.filter(validEvent) : [])),
    catchError(() => of([] as PromotionEvent[])),
    shareReplay(1),
  );
}
