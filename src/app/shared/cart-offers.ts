import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, of, shareReplay } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { Tier, mayGet } from './member-tier';

/** 滿額贈 running now (075): a gift packed with orders whose goods reach minAmount. Display only: checkout decides. */
export interface GiftOffer { id: string; name: string; membersOnly: boolean; tier?: 'blue' | 'red' | null; minAmount: string; giftName: string; quantity: number; }
/** 加價購 running now (075): one option at addonPrice (up to limit pieces) when the other goods reach minAmount. */
export interface AddonOffer {
  id: string; name: string; membersOnly: boolean; tier?: 'blue' | 'red' | null; minAmount: string; addonPrice: string; limit: number;
  sku: { skuId: string; familyId: string; familyName: string; label: string; regularPrice: string; imageUrl: string | null };
}
export interface CartOffers { gifts: GiftOffer[]; addons: AddonOffer[]; }

const okId = (v: unknown) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const okMoney = (v: unknown) => typeof v === 'string' && /^\d{1,9}\.\d{2}$/.test(v);
const validGift = (x: any): x is GiftOffer => !!x && okId(x.id) && typeof x.name === 'string' && typeof x.membersOnly === 'boolean' && okMoney(x.minAmount) &&
  typeof x.giftName === 'string' && !!x.giftName && Number.isInteger(x.quantity) && x.quantity >= 1 && x.quantity <= 10;
const validAddon = (x: any): x is AddonOffer => !!x && okId(x.id) && typeof x.name === 'string' && typeof x.membersOnly === 'boolean' && okMoney(x.minAmount) &&
  okMoney(x.addonPrice) && Number.isInteger(x.limit) && x.limit >= 1 && x.limit <= 10 && !!x.sku && okId(x.sku.skuId) && okId(x.sku.familyId) &&
  typeof x.sku.familyName === 'string' && okMoney(x.sku.regularPrice);

@Injectable({ providedIn: 'root' })
export class CartOffersApi {
  private readonly http = inject(HttpClient);
  /** Read once per page load; anything malformed is dropped, a failure shows nothing. */
  readonly offers$ = this.http.get<{ gifts?: unknown[]; addons?: unknown[] }>(`${environment.apiUrl}/promotions/cart-offers`).pipe(
    map((r): CartOffers => ({ gifts: Array.isArray(r?.gifts) ? r.gifts.filter(validGift) : [], addons: Array.isArray(r?.addons) ? r.addons.filter(validAddon) : [] })),
    catchError(() => of({ gifts: [], addons: [] } as CartOffers)),
    shareReplay(1),
  );
}

/** 滿額贈 hint: the gift reached (highest threshold) and the next one still to reach. */
export function giftProgress(gifts: GiftOffer[], goods: number, isMember: boolean, tier: Tier = 'white') {
  const mine = gifts.filter((g) => mayGet(g, isMember, tier)).sort((a, b) => Number(a.minAmount) - Number(b.minAmount));
  if (!mine.length) return null;
  const reached = [...mine].reverse().find((g) => goods >= Number(g.minAmount)) ?? null;
  const nextGift = mine.find((g) => goods < Number(g.minAmount)) ?? null;
  return { reached, next: nextGift ? { gift: nextGift, missing: Number(nextGift.minAmount) - goods } : null };
}

/** 加價購 rows for the cart: how far each is, and how many pieces are already in the cart. */
export function addonRows(addons: AddonOffer[], lines: { skuId: string; quantity: number; subtotal: number }[], isMember: boolean, tier: Tier = 'white') {
  const goods = lines.reduce((n, l) => n + l.subtotal, 0);
  return addons.filter((a) => mayGet(a, isMember, tier)).map((a) => {
    const own = lines.filter((l) => l.skuId === a.sku.skuId);
    const others = goods - own.reduce((n, l) => n + l.subtotal, 0);
    const inCart = own.reduce((n, l) => n + l.quantity, 0);
    return { offer: a, missing: Math.max(0, Number(a.minAmount) - others), inCart, full: inCart >= a.limit };
  });
}
