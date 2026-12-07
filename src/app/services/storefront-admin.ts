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
  sortOrder: number; active: boolean; startsAt: string | null; endsAt: string | null; version: string;
}
export interface BlockInput {
  placement: BlockPlacement; kicker: string; title: string; body: string; linkUrl: string; linkLabel: string;
  sortOrder: number; active: boolean; startsAt: string | null; endsAt: string | null;
}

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
  deleteBlock(id: string, expectedVersion: string) { return this.http.delete<{ deleted: true }>(`${this.base}/blocks/${encodeURIComponent(id)}`, { body: { expectedVersion } }); }
}
