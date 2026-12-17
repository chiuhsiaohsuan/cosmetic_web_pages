import { Injectable, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { PublicFamily } from './catalog-api';
import { viewerPrice } from '../shared/promotion-price';

const LD_ID = 'product-ld';
const SITE = 'https://chengyi-group.com.tw';

export interface ProductRating { average: number; count: number }

/**
 * The product page's schema.org Product for search engines: name, picture, description and one Offer per option
 * (the price a guest pays, in TWD, and whether it is in stock). The page (FamilyDetail) gives the product and
 * 顧客評論 (ProductReviews) gives the rating; both go into one script element so search engines see one product.
 */
export function productData(f: PublicFamily, image: (u: string | null) => string): Record<string, unknown> {
  const url = `${SITE}/products/family/${encodeURIComponent(f.familyId)}`;
  const images = [f.imageUrl, ...(f.mediaUrls ?? [])].filter((u): u is string => !!u).map(image)
    .filter((u, i, all) => /^https:\/\//.test(u) && all.indexOf(u) === i);
  const offers = (f.skus ?? []).map((s) => ({
    '@type': 'Offer',
    sku: s.code || s.skuId,
    ...(s.label ? { name: s.label } : {}),
    price: viewerPrice(s, false).unit,
    priceCurrency: 'TWD',
    availability: s.availability === 'available' ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
    itemCondition: 'https://schema.org/NewCondition',
    url: (f.skus.length > 1 ? `${url}?sku=${encodeURIComponent(s.skuId)}` : url),
  }));
  const prices = offers.map((o) => o.price);
  const description = String(f.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  return {
    name: f.name,
    url,
    ...(images.length ? { image: images } : {}),
    ...(description ? { description } : {}),
    ...(f.category?.name ? { category: f.category.name } : {}),
    ...(offers.length === 1 ? { sku: offers[0].sku, offers: offers[0] } : {}),
    ...(offers.length > 1 ? { offers: { '@type': 'AggregateOffer', priceCurrency: 'TWD', lowPrice: Math.min(...prices), highPrice: Math.max(...prices), offerCount: offers.length, offers } } : {}),
  };
}

@Injectable({ providedIn: 'root' })
export class ProductLd {
  private doc = inject(DOCUMENT);
  private product: Record<string, unknown> | null = null;
  private rating: (ProductRating & { name: string }) | null = null;

  setProduct(data: Record<string, unknown> | null) { this.product = data; this.render(); }
  setRating(name: string, r: ProductRating | null) { this.rating = r && r.count && r.average != null && name ? { ...r, name } : null; this.render(); }

  private render() {
    this.doc.getElementById(LD_ID)?.remove();
    const p = this.product, r = this.rating;
    if (!p && !r) return;
    const data: Record<string, unknown> = { '@context': 'https://schema.org', '@type': 'Product', ...(p ?? { name: r!.name }) };
    if (r && (!p || p['name'] === r.name))
      data['aggregateRating'] = { '@type': 'AggregateRating', ratingValue: r.average, reviewCount: r.count, bestRating: 5, worstRating: 1 };
    const el = this.doc.createElement('script');
    el.type = 'application/ld+json';
    el.id = LD_ID;
    el.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
    this.doc.head.appendChild(el);
  }
}
