import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, of, shareReplay } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

/** A 商品標籤 as the storefront shows it (後台 › 前台展示). */
export interface ProductTag { id: string; name: string; tone: string; shape?: string; }
/** 公告列 line, 側邊小卡片 or 快速選購 link. */
export interface StorefrontBlock {
  id: string; placement: 'banner' | 'side_card' | 'quick_link';
  kicker: string; title: string; body: string; linkUrl: string; linkLabel: string; sortOrder: number; endsAt: string | null;
  /** 059: a 小卡片's built-in icon or uploaded picture ('' = none); a link's 選購指南 section (null = 「更多」). */
  icon?: string; image?: string; sectionId?: string | null;
}
/** A 選購指南 section set by hand (059): the 精選 tags, one 事業部's 分類, or links. */
export interface CatalogSection { id: string; title: string; source: 'tags' | 'division' | 'links' | 'mixes'; divisionId: string | null; startOpen: boolean; }
export interface StorefrontContent {
  tags: ProductTag[]; links: StorefrontBlock[]; banners: StorefrontBlock[]; sideCards: StorefrontBlock[];
  /** null = the guide is built automatically. */
  catalog: CatalogSection[] | null;
}

export const EMPTY_STOREFRONT: StorefrontContent = { tags: [], links: [], banners: [], sideCards: [], catalog: null };
export function validTag(t: unknown): t is ProductTag {
  const x = t as ProductTag;
  return !!x && typeof x === 'object' && /^[1-9]\d{0,18}$/.test(x.id) && typeof x.name === 'string' && x.name.length <= 20
    // Colour and style names only pick CSS rules; an unknown one falls back to the default look (schema 057 added more).
    && typeof x.tone === 'string' && /^[a-z]{1,12}$/.test(x.tone) && (x.shape === undefined || (typeof x.shape === 'string' && /^[a-z]{1,12}$/.test(x.shape)));
}
/** Only site paths and https links are followed (the server refuses anything else; this is a second check). */
export function safeLink(url: string): string | null {
  return typeof url === 'string' && /^(\/[^/]|https:\/\/[^/])/.test(url) && !/[\s<>"']/.test(url) ? url : null;
}
/** Uploaded 小卡片 pictures live under /uploads/storefront/ only. */
const safeImage = (v: unknown) => (typeof v === 'string' && /^\/uploads\/storefront\/[0-9a-f-]{36}\.(png|jpg|webp)$/.test(v) ? v : '');
const block = (b: StorefrontBlock): StorefrontBlock | null =>
  b && typeof b.id === 'string' && typeof b.title === 'string'
    ? { ...b, linkUrl: safeLink(b.linkUrl) ?? '', icon: typeof b.icon === 'string' ? b.icon : '', image: safeImage(b.image), sectionId: typeof b.sectionId === 'string' ? b.sectionId : null }
    : null;
const section = (x: CatalogSection): CatalogSection | null =>
  x && typeof x.id === 'string' && typeof x.title === 'string' && ['tags', 'division', 'links', 'mixes'].includes(x.source)
    ? { id: x.id, title: x.title, source: x.source, divisionId: typeof x.divisionId === 'string' ? x.divisionId : null, startOpen: x.startOpen !== false }
    : null;

@Injectable({ providedIn: 'root' })
export class StorefrontContentApi {
  private readonly http = inject(HttpClient);
  /** Read once per page load; display content only, so a failure shows nothing. */
  readonly content$ = this.http.get<StorefrontContent>(`${environment.apiUrl}/storefront/content`).pipe(
    map((r) => ({
      tags: (r?.tags ?? []).filter(validTag),
      links: (r?.links ?? []).map(block).filter((b): b is StorefrontBlock => !!b && !!b.linkUrl),
      banners: (r?.banners ?? []).map(block).filter((b): b is StorefrontBlock => !!b),
      sideCards: (r?.sideCards ?? []).map(block).filter((b): b is StorefrontBlock => !!b),
      catalog: Array.isArray(r?.catalog) ? r.catalog.map(section).filter((x): x is CatalogSection => !!x) : null,
    })),
    catchError(() => of(EMPTY_STOREFRONT)),
    shareReplay(1),
  );
}
