import { isCanonicalMoney, parseMoneyToCents } from '../shared/money';
import { ContentLayout } from '../shared/product-content-v2';
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams, HttpErrorResponse } from '@angular/common/http';
import { catchError, map, of, throwError } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { BUSINESS_DEMO } from '../shared/business-divisions';
import { CatalogPrice } from '../shared/catalog-price';
import { PromotionOffer, SkuPromotion } from '../shared/promotion-price';
import { ProductTag, validTag } from '../shared/storefront-content';

export interface PublicSku {
  skuId: string;
  code: string;
  label: string;
  options: unknown;
  regularPrice: string;
  memberPrice: string | null;
  imageUrl: string | null;
  status: 'active';
  availability: 'available' | 'sold_out';
  maxQuantity: number;
  skuVersion: string;
  stockVersion: string;
  checkoutAllowed: false;
  /** 行銷活動: best promotion price for everyone and for members (absent before the server has promotions). */
  promotion?: SkuPromotion;
}
export interface PriceSummary {
  kind: 'single' | 'from' | 'range' | 'unavailable';
  basisSkuId: string | null;
  paired: boolean;
  regular: { min: string; max: string; from: boolean } | null;
  member: { min: string; max: string; from: boolean } | null;
}
export interface PublicFamily {
  familyId: string;
  name: string;
  description: string;
  slug: string;
  division: string;
  group: { id: string; name: string };
  category: { id: string; name: string };
  productKind: string;
  version: string;
  imageUrl: string | null;
  mediaUrls: string[];
  contentLayout?: ContentLayout | null;
  variantCount: number;
  labels: string[];
  priceSummary: PriceSummary;
  /** 前台展示: the 商品標籤 shown on the card (null = none), and every tag the product carries. Absent before 056. */
  tag?: ProductTag | null;
  tagIds?: string[];
  availability: 'available' | 'sold_out';
  checkoutAllowed: false;
  skus: PublicSku[];
}
export interface PublicDivision {
  divisionId: string;
  code: string;
  name: string;
  /** Page copy from 後台 › 商品分類 ('' = not shown; absent before migration 053). */
  eyebrow?: string;
  intro?: string;
  version: string;
  groups: { groupId: string; name: string; categories: { categoryId: string; name: string }[] }[];
}
export interface CatalogPage {
  items: PublicFamily[];
  total: string;
  nextCursor: string | null;
  checkoutAllowed: false;
}
export type CatalogCapability = {
  source: 'legacy' | 'v2';
  readEnabled: boolean;
  checkoutAllowed: false;
};
const validId = (v: unknown, sku = false): v is string =>
  typeof v === 'string' &&
  /^[1-9]\d{0,19}$/.test(v) &&
  BigInt(v) <= (sku ? 2147483647n : 18446744073709551615n);
const price = (v: unknown): v is string =>
  isCanonicalMoney(v);
function invalid(): never {
  throw Error('商品目錄資料格式不符，請稍後重試。');
}
export function validateFamily(f: PublicFamily): PublicFamily {
  if (
    !f ||
    !validId(f.familyId) ||
    f.checkoutAllowed !== false ||
    !Array.isArray(f.skus) ||
    f.skus.length !== f.variantCount ||
    !f.skus.length ||
    !['beauty', 'food', 'agriculture'].includes(f.division) ||
    typeof f.name !== 'string' ||
    !f.group ||
    !f.category ||
    !Array.isArray(f.mediaUrls) ||
    f.mediaUrls.some((url) => typeof url !== 'string' || !/^\/api\/v2\/catalog\/assets\/[1-9]\d*$/.test(url))
  )
    invalid();
  if (new Set(f.skus.map((s) => s.skuId)).size !== f.skus.length) invalid();
  if (f.tag !== undefined && f.tag !== null && !validTag(f.tag)) invalid();
  if (f.tagIds !== undefined && (!Array.isArray(f.tagIds) || f.tagIds.some((x) => typeof x !== 'string' || !/^[1-9]\d{0,18}$/.test(x)))) invalid();
  for (const s of f.skus) {
    if (
      !validId(s.skuId, true) ||
      !price(s.regularPrice) ||
      (s.memberPrice !== null &&
        (!price(s.memberPrice) || parseMoneyToCents(s.memberPrice) > parseMoneyToCents(s.regularPrice))) ||
      s.checkoutAllowed !== false ||
      s.status !== 'active' ||
      !['available', 'sold_out'].includes(s.availability) ||
      !Number.isSafeInteger(s.maxQuantity) ||
      s.maxQuantity < 0 ||
      s.maxQuantity > 100 ||
      (s.availability === 'sold_out' && s.maxQuantity !== 0) ||
      typeof s.label !== 'string' ||
      (s.promotion !== undefined && !validPromotion(s.promotion, s.regularPrice))
    )
      invalid();
  }
  const p = f.priceSummary;
  if (!p || !['single', 'from', 'range', 'unavailable'].includes(p.kind)) invalid();
  if (p.kind === 'unavailable') {
    if (
      p.regular !== null ||
      p.member !== null ||
      p.basisSkuId !== null ||
      f.availability !== 'sold_out' ||
      f.skus.some((s) => s.availability === 'available')
    )
      invalid();
  } else {
    if (
      !p.regular ||
      !p.member ||
      ![p.regular.min, p.regular.max, p.member.min, p.member.max].every(price) ||
      parseMoneyToCents(p.regular.min) > parseMoneyToCents(p.regular.max) ||
      parseMoneyToCents(p.member.min) > parseMoneyToCents(p.member.max)
    )
      invalid();
    if (p.paired) {
      const s = f.skus.find((s) => s.skuId === p.basisSkuId);
      if (
        !s ||
        s.availability !== 'available' ||
        s.regularPrice !== p.regular.min ||
        (s.memberPrice ?? s.regularPrice) !== p.member.min
      )
        invalid();
    } else if (p.kind !== 'range' || p.basisSkuId !== null) invalid();
  }
  return f;
}
export function displayPrice(f: PublicFamily): CatalogPrice | null {
  const p = f.priceSummary;
  if (!p.regular || !p.member)
    return {
      regularMin: 0,
      regularMax: 0,
      memberMin: 0,
      memberMax: 0,
      regularFrom: false,
      memberFrom: false,
      range: false,
      showMember: false,
      available: false,
      basisId: '',
    };
  return {
    regularMin: Number(p.regular.min),
    regularMax: Number(p.regular.max),
    memberMin: Number(p.member.min),
    memberMax: Number(p.member.max),
    regularFrom: p.regular.from,
    memberFrom: p.member.from,
    range: p.kind === 'range',
    showMember: f.skus.some(
      (s) =>
        s.availability === 'available' &&
        s.memberPrice !== null &&
        parseMoneyToCents(s.memberPrice) < parseMoneyToCents(s.regularPrice),
    ),
    available: true,
    basisId: p.basisSkuId || '',
  };
}
@Injectable({ providedIn: 'root' })
export class CatalogApi {
  private http = inject(HttpClient);
  private demo = inject(BUSINESS_DEMO);
  private base = environment.apiUrl + '/v2';
  capabilities() {
    return this.http.get<CatalogCapability>(this.base + '/catalog/capabilities').pipe(
      map((c) => {
        if (!c || c.checkoutAllowed !== false || c.source !== (c.readEnabled ? 'v2' : 'legacy'))
          invalid();
        return c;
      }),
      catchError((e) =>
        e instanceof HttpErrorResponse && e.status === 404
          ? of({
              source: 'legacy',
              readEnabled: false,
              checkoutAllowed: false,
            } as CatalogCapability)
          : throwError(() => e),
      ),
    );
  }
  list(values: Record<string, string>) {
    const params = new HttpParams({ fromObject: values });
    return this.http.get<CatalogPage>(this.base + '/catalog/families', { params }).pipe(
      map((p) => {
        if (
          !p ||
          p.checkoutAllowed !== false ||
          !Array.isArray(p.items) ||
          !/^(0|[1-9]\d*)$/.test(p.total) ||
          (p.nextCursor !== null && typeof p.nextCursor !== 'string')
        )
          invalid();
        p.items.forEach(validateFamily);
        return p;
      }),
    );
  }
  divisions() {
    return this.http.get<{ items: PublicDivision[] }>(this.base + '/business-divisions').pipe(
      map((response) => {
        if (
          !response ||
          !Array.isArray(response.items) ||
          new Set(response.items.map((d) => d.code)).size !== response.items.length
        )
          invalid();
        for (const d of response.items) {
          if (
            !validId(d.divisionId) ||
            !['beauty', 'food', 'agriculture'].includes(d.code) ||
            typeof d.name !== 'string' ||
            (d.eyebrow !== undefined && typeof d.eyebrow !== 'string') ||
            (d.intro !== undefined && typeof d.intro !== 'string') ||
            !Array.isArray(d.groups)
          )
            invalid();
          for (const g of d.groups) {
            if (!validId(g.groupId) || typeof g.name !== 'string' || !Array.isArray(g.categories))
              invalid();
            for (const c of g.categories)
              if (!validId(c.categoryId) || typeof c.name !== 'string') invalid();
          }
        }
        return response;
      }),
    );
  }
  family(id: string) {
    if (!validId(id)) return throwError(() => Error('商品編號無效'));
    return this.http
      .get<PublicFamily>(this.base + '/catalog/families/' + id)
      .pipe(map(validateFamily));
  }
  legacySku(id: string) {
    if (!validId(id, true)) return throwError(() => Error('規格編號無效'));
    return this.http
      .get<{
        source: 'legacy' | 'v2';
        skuId?: string;
        family?: PublicFamily;
        selectedSkuId?: string;
      }>(this.base + '/catalog/skus/' + id + '/family')
      .pipe(
        map((r) => {
          if (r.source === 'v2') {
            if (!r.family || r.selectedSkuId !== id) invalid();
            validateFamily(r.family);
          } else if (r.source !== 'legacy' || r.skuId !== id) invalid();
          return r;
        }),
      );
  }
  image(value: string | null) {
    if (value && /^\/api\/v2\/catalog\/assets\/[1-9]\d{0,19}$/.test(value))
      return environment.apiUrl.replace(/\/api\/?$/, '') + value;
    if (this.demo && value && /^\/uploads\/demo-[a-z0-9-]+\.svg$/.test(value)) return value;
    return '/catalog-placeholder.svg';
  }
}

/** A promotion offer must be a whole-NT$ price below the regular price, with its % off and audience. */
function validOffer(o: PromotionOffer | null, regular: string, membersAllowed: boolean): boolean {
  if (o === null) return true;
  try {
    return typeof o === 'object' && /^[1-9]\d{0,18}$/.test(o.promotionId) && typeof o.name === 'string' && typeof o.badgeText === 'string' &&
      typeof o.membersOnly === 'boolean' && (membersAllowed || !o.membersOnly) && Number.isInteger(o.percentOff) && o.percentOff >= 0 && o.percentOff < 100 &&
      parseMoneyToCents(o.price) > 0n && parseMoneyToCents(o.price) % 100n === 0n && parseMoneyToCents(o.price) < parseMoneyToCents(regular) && !Number.isNaN(Date.parse(o.endsAt));
  } catch { return false; }
}
function validPromotion(p: SkuPromotion, regular: string): boolean {
  return !!p && typeof p === 'object' && validOffer(p.all, regular, false) && validOffer(p.members, regular, true);
}
