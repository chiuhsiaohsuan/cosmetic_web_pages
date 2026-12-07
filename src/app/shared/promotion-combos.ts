import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** One option of a 組合價, as the storefront shows it. */
export interface ComboItem {
  skuId: string; familyId: string; familyName: string; slug: string; label: string; quantity: number;
  regularPrice: string; memberPrice: string | null;
}
/** A running 優惠組合 (行銷活動 phase 5). Display only: checkout decides on the server. */
export interface ComboOffer {
  id: string; name: string; kind: 'bundle' | 'mix_match'; membersOnly: boolean; badgeText: string; endsAt: string;
  /** 組合價 */
  setPrice?: string; regularTotal?: string; items?: ComboItem[];
  /** 搭配優惠 */
  minQuantity?: number; scope?: 'all' | 'targets'; familyIds?: string[] | null;
  reward?: { type: 'percent'; percentOffBps: number } | { type: 'amount'; amount: string } | { type: 'set_price'; setPrice: string };
  targets?: { type: 'division' | 'category' | 'family' | 'tag'; id: string; name: string }[];
}

const okId = (v: unknown) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const okMoney = (v: unknown) => typeof v === 'string' && /^\d{1,9}\.\d{2}$/.test(v);
/** Drops anything malformed: a broken offer is never shown (and never added to the cart). */
export function validCombo(x: any): x is ComboOffer {
  if (!x || !okId(x.id) || typeof x.name !== 'string' || !['bundle', 'mix_match'].includes(x.kind) || typeof x.membersOnly !== 'boolean') return false;
  if (x.kind === 'bundle')
    return okMoney(x.setPrice) && okMoney(x.regularTotal) && Array.isArray(x.items) && x.items.length > 0 && x.items.length <= 10 &&
      x.items.every((i: any) => okId(i.skuId) && okId(i.familyId) && typeof i.familyName === 'string' && Number.isInteger(i.quantity) && i.quantity >= 1 && i.quantity <= 20 && okMoney(i.regularPrice));
  return Number.isInteger(x.minQuantity) && x.minQuantity >= 2 && x.minQuantity <= 20 && !!x.reward &&
    (x.familyIds === null || (Array.isArray(x.familyIds) && x.familyIds.every(okId)));
}

@Injectable({ providedIn: 'root' })
export class PromotionCombosApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/promotions/combos`;
  private read(url: string): Observable<ComboOffer[]> {
    return this.http.get<{ items: unknown[] }>(url).pipe(
      map((r) => (Array.isArray(r?.items) ? r.items.filter(validCombo) : [])),
      catchError(() => of([] as ComboOffer[])),
    );
  }
  /** Every running combo, read once per page load. */
  readonly all$ = this.read(this.base).pipe(shareReplay(1));
  /** Combos one product belongs to (its 組合價 sets, and 搭配優惠 that cover it). */
  forFamily(familyId: string) { return this.read(`${this.base}?familyId=${encodeURIComponent(familyId)}`); }
}

const nt = (money: string | number) => 'NT$ ' + Math.round(Number(money)).toLocaleString('en-US');
/** 「任選 3 件 9 折」「任選 2 件折 NT$ 200」「任選 3 件 NT$ 1,000」 */
export function comboHeadline(c: ComboOffer): string {
  if (c.kind === 'bundle') return `組合價 ${nt(c.setPrice!)}`;
  const r = c.reward!;
  if (r.type === 'percent') { const zhe = 100 - r.percentOffBps / 100; return `任選 ${c.minQuantity} 件 ${zhe % 10 === 0 ? zhe / 10 : zhe} 折`; }
  if (r.type === 'amount') return `任選 ${c.minQuantity} 件折 ${nt(r.amount)}`;
  return `任選 ${c.minQuantity} 件 ${nt(r.setPrice)}`;
}
/** Where a 搭配優惠 applies: 「全館」 or the names of its targets. */
export function comboRange(c: ComboOffer): string {
  if (c.kind !== 'mix_match') return '';
  return c.scope === 'all' ? '全館一般商品' : (c.targets ?? []).map((t) => t.name).join('、') || '指定商品';
}

/** A cart line as the hint needs it. */
export interface HintLine { skuId: string; familyId: string; quantity: number; name: string; onPromotion: boolean; }
/**
 * Cart hints (display only — the quote shows what checkout really applies): which combos the cart already makes, and
 * what is missing for the closest one. 特價 items never count, like at checkout.
 */
/** What the cart hint offers for the closest combo: its 搭配優惠 page, or the options a 組合價 set still lacks. */
export type HintAction = { kind: 'mix'; comboId: string } | { kind: 'bundle'; comboId: string; items: { familyId: string; skuId: string; quantity: number }[] };
export function comboHints(combos: ComboOffer[], lines: HintLine[], isMember: boolean): { reached: string[]; next: string | null; action: HintAction | null } {
  const reached: string[] = [];
  let next: { text: string; missing: number; action: HintAction } | null = null;
  const usable = lines.filter((l) => !l.onPromotion);
  const consider = (text: string, missing: number, action: HintAction) => { if (!next || missing < next.missing) next = { text, missing, action }; };
  for (const c of combos) {
    if (c.membersOnly && !isMember) continue;
    if (c.kind === 'bundle') {
      const parts = c.items!.map((i) => ({ i, have: usable.find((l) => l.skuId === i.skuId)?.quantity ?? 0 }));
      if (parts.every((p) => p.have >= p.i.quantity)) { reached.push(`「${c.name}」組合價`); continue; }
      const missing = parts.filter((p) => p.have < p.i.quantity);
      if (missing.length < parts.length)
        consider(`再加入${missing.map((p) => `「${p.i.familyName}${p.i.label ? ' ' + p.i.label : ''}」`).join('、')}，即享「${c.name}」${comboHeadline(c)}`, missing.reduce((n, p) => n + p.i.quantity - p.have, 0),
          { kind: 'bundle', comboId: c.id, items: missing.map((p) => ({ familyId: p.i.familyId, skuId: p.i.skuId, quantity: p.i.quantity - p.have })) });
    } else {
      const n = usable.filter((l) => c.scope === 'all' || (c.familyIds ?? []).includes(l.familyId)).reduce((s, l) => s + l.quantity, 0);
      if (n >= c.minQuantity!) reached.push(`「${c.name}」${comboHeadline(c)}`);
      else if (n > 0) consider(`再選 ${c.minQuantity! - n} 件${comboRange(c) === '全館一般商品' ? '' : '（' + comboRange(c) + '）'}，即享「${c.name}」${comboHeadline(c)}`, c.minQuantity! - n, { kind: 'mix', comboId: c.id });
    }
  }
  const best = next as { text: string; action: HintAction } | null;
  return { reached, next: best ? best.text : null, action: best ? best.action : null };
}

/**
 * The combos a product is part of, for its card: 組合價 sets that hold one of its options, and 搭配優惠 over a range that
 * covers it. A site-wide 搭配優惠 is left out (it is on every card, so it says nothing about this one).
 */
export function familyCombos(combos: ComboOffer[], familyId: string): ComboOffer[] {
  return combos.filter((c) => c.kind === 'bundle' ? (c.items ?? []).some((i) => i.familyId === familyId) : c.scope !== 'all' && (c.familyIds ?? []).includes(familyId));
}
/** Card wording: 「組合價」 or the 搭配優惠 headline (「任選 2 件 NT$ 1,500」). */
export function comboBadge(c: ComboOffer): string {
  return (c.membersOnly ? '會員・' : '') + (c.kind === 'bundle' ? '組合價優惠' : comboHeadline(c));
}

/**
 * 搭配優惠 選購頁 estimate (display only — checkout prices on the server). units are the buyer's unit prices (whole NT$)
 * of the picked items that count (特價 items do not). Like checkout, the most expensive items make the sets.
 */
export function mixEstimate(c: ComboOffer, units: number[]): { count: number; sets: number; missing: number; saving: number } {
  const n = c.minQuantity ?? 0;
  if (c.kind !== 'mix_match' || n < 2 || !c.reward) return { count: units.length, sets: 0, missing: 0, saving: 0 };
  const sorted = [...units].sort((a, b) => b - a);
  const sets = Math.floor(sorted.length / n);
  const value = sorted.slice(0, sets * n).reduce((s, u) => s + u, 0);
  const r = c.reward;
  const saving = !sets ? 0
    : r.type === 'percent' ? Math.floor((value * r.percentOffBps) / 10000)
    : r.type === 'amount' ? Math.min(Math.round(Number(r.amount)) * sets, value)
    : Math.max(value - Math.round(Number(r.setPrice)) * sets, 0);
  return { count: sorted.length, sets, missing: n - (sorted.length % n), saving };
}
