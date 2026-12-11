import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

export type TagTone = 'green' | 'gold' | 'neutral' | 'ink' | 'sage' | 'rose' | 'blush' | 'terracotta' | 'blue' | 'plum';
export type TagShape = 'ribbon' | 'label' | 'pill' | 'outline';
export interface AdminTag { id: string; name: string; tone: TagTone; shape: TagShape; sortOrder: number; showInNav: boolean; active: boolean; version: string; productCount: number; }
export interface TagInput { name: string; tone: TagTone; shape: TagShape; sortOrder: number; showInNav: boolean; active: boolean; }
export interface ProductTagRow { familyId: string; name: string; status: string; tagIds: string[]; displayTagId: string | null; }
export type BlockPlacement = 'banner' | 'side_card' | 'quick_link';
export interface AdminBlock {
  id: string; placement: BlockPlacement; kicker: string; title: string; body: string; linkUrl: string; linkLabel: string;
  /** 059: a 小卡片's icon or picture ('' = none) and a link's 選購指南 section (null = 「更多」); absent before 059. */
  icon?: string; image?: string; sectionId?: string | null;
  sortOrder: number; active: boolean; startsAt: string | null; endsAt: string | null; version: string;
}
export interface BlockInput {
  placement: BlockPlacement; kicker: string; title: string; body: string; linkUrl: string; linkLabel: string;
  icon: string; image: string; sectionId: string | null;
  sortOrder: number; active: boolean; startsAt: string | null; endsAt: string | null;
}
/** 選購指南 section (059). */
/** 商品排序 (060): a pinned product as the admin list shows it. */
export interface PinRow { familyId: string; name: string; status: string; }
export type SectionSource = 'tags' | 'division' | 'links' | 'mixes';
export interface CatalogSectionRow { id: string; title: string; source: SectionSource; divisionId: string | null; sortOrder: number; startOpen: boolean; active: boolean; version: string; }
export interface SectionInput { title: string; source: SectionSource; divisionId: string | null; sortOrder: number; startOpen: boolean; active: boolean; }
export const SOURCE_LABEL: Record<SectionSource, string> = { tags: '精選商品標籤', division: '事業部的商品分類', links: '自訂連結', mixes: '進行中的搭配優惠' };

/** Colours in the order the admin sees them (schema 057). */
export const TONE_LABEL: Record<TagTone, string> = {
  green: '品牌綠', sage: '淺綠', gold: '金色', neutral: '米白', ink: '墨黑', rose: '玫瑰', blush: '粉霧', terracotta: '赭紅', blue: '霧藍', plum: '藕紫',
};
export const SHAPE_LABEL: Record<TagShape, string> = { ribbon: '直式書籤', label: '橫式標牌', pill: '圓角標籤', outline: '線框標籤' };
export const PLACEMENT_LABEL: Record<BlockPlacement, string> = { banner: '公告列', side_card: '側邊小卡片', quick_link: '快速選購連結' };

/** 後台 › 前台展示 API. */
@Injectable({ providedIn: 'root' })
export class StorefrontAdminApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/admin/storefront`;
  tags() { return this.http.get<{ items: AdminTag[] }>(`${this.base}/tags`); }
  createTag(body: TagInput) { return this.http.post<{ item: AdminTag }>(`${this.base}/tags`, body); }
  updateTag(id: string, body: TagInput & { expectedVersion: string }) { return this.http.put<{ item: AdminTag }>(`${this.base}/tags/${encodeURIComponent(id)}`, body); }
  productTags(q: string, page: number) {
    return this.http.get<{ total: number; items: ProductTagRow[] }>(`${this.base}/product-tags`, { params: { q, page: String(page) } });
  }
  setProductTags(familyId: string, tagIds: string[], displayTagId: string | null) {
    return this.http.put<{ item: { familyId: string; tagIds: string[]; displayTagId: string | null } }>(`${this.base}/product-tags/${encodeURIComponent(familyId)}`, { tagIds, displayTagId });
  }
  /** 批次套用: add one tag to many products (it is shown on cards that show none yet), or take it off them. */
  bulkProductTag(tagId: string, action: 'add' | 'remove', familyIds: string[]) {
    return this.http.post<{ changed: number; shown?: number }>(`${this.base}/tags/${encodeURIComponent(tagId)}/products`, { action, familyIds });
  }
  blocks() { return this.http.get<{ items: AdminBlock[] }>(`${this.base}/blocks`); }
  createBlock(body: BlockInput) { return this.http.post<{ item: AdminBlock }>(`${this.base}/blocks`, body); }
  updateBlock(id: string, body: BlockInput & { expectedVersion: string }) { return this.http.put<{ item: AdminBlock }>(`${this.base}/blocks/${encodeURIComponent(id)}`, body); }
  /** 小卡片 picture: stored at once, referenced when the card is saved. */
  uploadImage(file: File) {
    const form = new FormData();
    form.append('image', file);
    return this.http.post<{ image: string }>(`${this.base}/images`, form);
  }
  sections() { return this.http.get<{ items: CatalogSectionRow[] }>(`${this.base}/catalog-sections`); }
  createSection(body: SectionInput) { return this.http.post<{ item: CatalogSectionRow }>(`${this.base}/catalog-sections`, body); }
  updateSection(id: string, body: SectionInput & { expectedVersion: string }) {
    return this.http.put<{ item: CatalogSectionRow }>(`${this.base}/catalog-sections/${encodeURIComponent(id)}`, body);
  }
  deleteSection(id: string, expectedVersion: string) {
    return this.http.delete<{ deleted: true }>(`${this.base}/catalog-sections/${encodeURIComponent(id)}`, { body: { expectedVersion } });
  }
  /** 拖曳排序: every section id in the new order, saved at once. */
  /** 置頂商品 (060): ready=false before the migration. */
  pins() { return this.http.get<{ ready: boolean; items: PinRow[] }>(`${this.base}/pins`); }
  savePins(familyIds: string[]) { return this.http.put<{ ready: boolean; items: PinRow[] }>(`${this.base}/pins`, { familyIds }); }
  orderSections(ids: string[]) { return this.http.put<{ items: CatalogSectionRow[] }>(`${this.base}/catalog-sections/order`, { ids }); }
  /** 改為自訂目錄 (writes the automatic guide as sections) / 恢復自動目錄 (removes every section). */
  customizeCatalog() { return this.http.post<{ items: CatalogSectionRow[] }>(`${this.base}/catalog/customize`, {}); }
  resetCatalog() { return this.http.post<{ items: CatalogSectionRow[] }>(`${this.base}/catalog/reset`, {}); }
  deleteBlock(id: string, expectedVersion: string) { return this.http.delete<{ deleted: true }>(`${this.base}/blocks/${encodeURIComponent(id)}`, { body: { expectedVersion } }); }
}
