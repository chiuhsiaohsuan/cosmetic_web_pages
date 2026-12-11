import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** One option of a 組合價, as the storefront shows it. */
export interface ComboItem {
  skuId: string; familyId: string; familyName: string; slug: string; label: string; quantity: number;
  regularPrice: string; memberPrice: string | null;
  /** The option's picture (or the product's main one); null shows the placeholder. */
  imageUrl?: string | null;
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
  /** 分區搭配 (065): each 區 with its quantity per set, range and products; empty or missing = one range. */
  zones?: ComboZone[];
}
export interface ComboZone { quantity: number; targets: { type: 'division' | 'category' | 'family' | 'tag'; id: string; name: string }[]; familyIds: string[]; }
const ZONE_LETTERS = ['A 區', 'B 區', 'C 區'];

const okId = (v: unknown) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const okMoney = (v: unknown) => typeof v === 'string' && /^\d{1,9}\.\d{2}$/.test(v);
/** Drops anything malformed: a broken offer is never shown (and never added to the cart). */
export function validCombo(x: any): x is ComboOffer {
  if (!x || !okId(x.id) || typeof x.name !== 'string' || !['bundle', 'mix_match'].includes(x.kind) || typeof x.membersOnly !== 'boolean') return false;
  if (x.kind === 'bundle')
    return okMoney(x.setPrice) && okMoney(x.regularTotal) && Array.isArray(x.items) && x.items.length > 0 && x.items.length <= 10 &&
      x.items.every((i: any) => okId(i.skuId) && okId(i.familyId) && typeof i.familyName === 'string' && Number.isInteger(i.quantity) && i.quantity >= 1 && i.quantity <= 20 && okMoney(i.regularPrice));
  return Number.isInteger(x.minQuantity) && x.minQuantity >= 2 && x.minQuantity <= 20 && !!x.reward &&
    (x.familyIds === null || (Array.isArray(x.familyIds) && x.familyIds.every(okId))) &&
    (x.zones === undefined || (Array.isArray(x.zones) && x.zones.length <= 3 && x.zones.every((z: any) =>
      z && Number.isInteger(z.quantity) && z.quantity >= 1 && z.quantity <= 20 && Array.isArray(z.targets) && Array.isArray(z.familyIds) && z.familyIds.every(okId))));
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
const zoned = (c: ComboOffer) => c.kind === 'mix_match' && (c.zones?.length ?? 0) > 0;
/** A 區 by what it holds: 「精華、化妝水」, or 「A 區」 when its range has no shown name. */
export function zoneName(c: ComboOffer, k: number): string {
  return (c.zones?.[k]?.targets ?? []).map((t) => t.name).join('、') || ZONE_LETTERS[k];
}
/** 「任選 3 件」 or, 分區, 「精華 1 件 + 乳霜 1 件」. */
function picks(c: ComboOffer) {
  return zoned(c) ? c.zones!.map((z, k) => `「${zoneName(c, k)}」${z.quantity} 件`).join(' + ') : `任選 ${c.minQuantity} 件`;
}
/** 「任選 3 件 9 折」「任選 2 件折 NT$ 200」「任選 3 件 NT$ 1,000」「「精華」1 件 + 「乳霜」1 件 NT$ 1,500」 */
export function comboHeadline(c: ComboOffer): string {
  if (c.kind === 'bundle') return `組合價 ${nt(c.setPrice!)}`;
  const r = c.reward!;
  if (r.type === 'percent') { const zhe = 100 - r.percentOffBps / 100; return `${picks(c)} ${zhe % 10 === 0 ? zhe / 10 : zhe} 折`; }
  if (r.type === 'amount') return `${picks(c)}折 ${nt(r.amount)}`;
  return `${picks(c)} ${nt(r.setPrice)}`;
}
/** Where a 搭配優惠 applies: 「全館」, the names of its targets, or (分區) each 區's: 「精華 + 乳霜」. */
export function comboRange(c: ComboOffer): string {
  if (c.kind !== 'mix_match') return '';
  if (zoned(c)) return c.zones!.map((_, k) => zoneName(c, k)).join(' + ');
  return c.scope === 'all' ? '全館一般商品' : (c.targets ?? []).map((t) => t.name).join('、') || '指定商品';
}
/** How a set is made, for notes: 「每 3 件」 or 「每組「精華」1 件 + 「乳霜」1 件」. */
export function comboSetText(c: ComboOffer): string { return zoned(c) ? `每組${picks(c)}` : `每 ${c.minQuantity} 件`; }

/**
 * 分區搭配 sets (same rule as checkout): masks say which 區 each unit may fill (bit k = 區 k), sorted by price, most
 * expensive first. Returns the number of full sets and the chosen units' indexes.
 */
export function zoneSets(masks: number[], quantities: number[]): { sets: number; chosen: number[] } {
  const all = (1 << quantities.length) - 1;
  const demand = (S: number, sets: number) => quantities.reduce((n, q, k) => (S & (1 << k) ? n + q * sets : n), 0);
  let sets = Infinity;
  for (let S = 1; S <= all; S++) sets = Math.min(sets, Math.floor(masks.filter((m) => m & S).length / demand(S, 1)));
  if (!Number.isFinite(sets) || sets < 1) return { sets: 0, chosen: [] };
  const taken = new Array(all + 1).fill(0), chosen: number[] = [], total = demand(all, sets);
  const fits = (mask: number) => {
    for (let S = 1; S <= all; S++) {
      let only = (mask & ~S) === 0 ? 1 : 0;
      for (let m = 1; m <= all; m++) if ((m & ~S) === 0) only += taken[m];
      if (only > demand(S, sets)) return false;
    }
    return true;
  };
  masks.forEach((m, i) => { if (chosen.length < total && m && fits(m)) { taken[m]++; chosen.push(i); } });
  return { sets, chosen };
}
/** Which 區 a product may fill (bit k = 區 k). */
const maskOf = (c: ComboOffer, familyId: string) => (c.zones ?? []).reduce((m, z, k) => (z.familyIds.includes(familyId) ? m | (1 << k) : m), 0);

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
    } else if (zoned(c)) {
      const masks = usable.flatMap((l) => Array<number>(l.quantity).fill(maskOf(c, l.familyId))).filter(Boolean);
      if (zoneSets(masks, c.zones!.map((z) => z.quantity)).sets) { reached.push(`「${c.name}」${comboHeadline(c)}`); continue; }
      if (!masks.length) continue;
      // What one set still lacks, 區 by 區 (a product in two 區 counts for each: a hint, not the checkout rule).
      const lacks = c.zones!.map((z, k) => ({ k, n: Math.max(0, z.quantity - masks.filter((m) => m & (1 << k)).length) })).filter((x) => x.n);
      const missing = Math.max(lacks.reduce((s, x) => s + x.n, 0), c.minQuantity! - masks.length, 1);
      const what = lacks.length ? lacks.map((x) => `「${zoneName(c, x.k)}」${x.n} 件`).join('、') : `${missing} 件`;
      consider(`再選${what}，即享「${c.name}」${comboHeadline(c)}`, missing, { kind: 'mix', comboId: c.id });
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
export function mixEstimate(c: ComboOffer, units: number[], families: string[] = []): { count: number; sets: number; missing: number; saving: number } {
  const n = c.minQuantity ?? 0;
  if (c.kind !== 'mix_match' || n < 2 || !c.reward) return { count: units.length, sets: 0, missing: 0, saving: 0 };
  let sets: number, value: number, missing: number;
  const count = units.length;
  if (zoned(c)) {
    // 分區: families[i] is the product of units[i]; the sets follow the checkout rule.
    const sorted = units.map((u, i) => ({ u, mask: maskOf(c, families[i] ?? '') })).sort((a, b) => b.u - a.u);
    const r = zoneSets(sorted.map((x) => x.mask), c.zones!.map((z) => z.quantity));
    sets = r.sets;
    value = r.chosen.reduce((s, i) => s + sorted[i].u, 0);
    // Items still needed for the next set, 區 by 區 (an estimate when a product is in two 區).
    missing = Math.max(1, c.zones!.reduce((s, z, k) => s + Math.max(0, (sets + 1) * z.quantity - sorted.filter((x) => x.mask & (1 << k)).length), 0));
  } else {
    // Like checkout, only products in the range count (when the caller says which product each unit is).
    const inRange = (i: number) => c.scope === 'all' || !families.length || (c.familyIds ?? []).includes(families[i]);
    const sorted = units.filter((_, i) => inRange(i)).sort((a, b) => b - a);
    sets = Math.floor(sorted.length / n);
    value = sorted.slice(0, sets * n).reduce((s, u) => s + u, 0);
    missing = n - (sorted.length % n);
  }
  const r = c.reward;
  const saving = !sets ? 0
    : r.type === 'percent' ? Math.floor((value * r.percentOffBps) / 10000)
    : r.type === 'amount' ? Math.min(Math.round(Number(r.amount)) * sets, value)
    : Math.max(value - Math.round(Number(r.setPrice)) * sets, 0);
  return { count, sets, missing, saving };
}
