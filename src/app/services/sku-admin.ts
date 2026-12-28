import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { ContentLayout } from '../shared/product-content-v2';

export interface TaxonomyDivision { id: string; code: string; name: string; eyebrow?: string | null; intro?: string | null; sort_order: number; is_active: boolean; show_in_nav: boolean; version: string; }
export interface TaxonomyGroup { id: string; division_id: string | null; name: string; slug: string; sort_order: number; is_active: boolean; show_in_nav: boolean; version: string; }
export interface TaxonomyCategory { id: string; division_id: string | null; group_id: string | null; name: string; slug: string; sort_order: number; is_active: boolean; show_in_nav: boolean; version: string; }
export interface TaxonomyData { divisions: TaxonomyDivision[]; groups: TaxonomyGroup[]; categories: TaxonomyCategory[]; }
export interface AdminSku {
  skuId: string;
  familyId: string;
  code: string;
  label: string;
  options: Record<string, unknown>;
  regularPrice: string;
  memberPrice: string | null;
  stock: number;
  status: string;
  imageAssetId: string | null;
  sortOrder: number;
  skuVersion: string;
  stockVersion: string;
  pointsOnly?: boolean;
}
export interface AdminFamily {
  familyId: string;
  divisionId: string;
  categoryId: string;
  name: string;
  description: string;
  mainAssetId: string;
  productKind: string;
  deliveryApproved?: boolean;
  contentLayout?: ContentLayout | null;
  status: string;
  version: string;
  mediaAssetIds: string[];
  skus: AdminSku[];
}
export interface MallProduct {
  familyId: string; name: string; description: string; familyStatus: string; mainAssetId: string; categoryId: string;
  skuId: string; stock: number; stockVersion: string; skuStatus: string;
  pointsCost: number | null; perOrderLimit: number | null; offerStatus: string | null; offerVersion: string | null;
  /** 限定兌換 (084): lowest member tier allowed to redeem ('white' = every member). */
  minTier?: 'white' | 'blue' | 'red';
}
export interface SkuInput {
  code: string;
  label: string;
  options: Record<string, unknown>;
  regularPrice: string;
  memberPrice: string | null;
  status: 'inactive' | 'active';
  imageAssetId?: string | null;
  initialStock?: 0;
}

@Injectable({ providedIn: 'root' })
export class SkuAdminApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/v2/admin/catalog`;
  private readonly taxonomyBase = `${this.base}/taxonomy`;

  private headers() {
    return new HttpHeaders({ 'Idempotency-Key': crypto.randomUUID() });
  }
  taxonomy() {
    return this.http.get<TaxonomyData>(this.taxonomyBase, { withCredentials: true });
  }
  createDivision(body: { code: string; name: string; eyebrow?: string; intro?: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.post<{ id: string; version: string }>(`${this.taxonomyBase}/divisions`, body, { withCredentials: true, headers: this.headers() });
  }
  patchDivision(id: string, body: { expectedVersion: string; name: string; eyebrow?: string; intro?: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.patch<{ id: string; version: string }>(`${this.taxonomyBase}/divisions/${encodeURIComponent(id)}`, body, { withCredentials: true, headers: this.headers() });
  }
  createGroup(body: { divisionId: string; name: string; slug: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.post<{ id: string; version: string }>(`${this.taxonomyBase}/groups`, body, { withCredentials: true, headers: this.headers() });
  }
  patchGroup(id: string, body: { expectedVersion: string; name: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.patch<{ id: string; version: string }>(`${this.taxonomyBase}/groups/${encodeURIComponent(id)}`, body, { withCredentials: true, headers: this.headers() });
  }
  createCategory(body: { divisionId: string; groupId: string; name: string; slug: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.post<{ id: string; version: string }>(`${this.taxonomyBase}/categories`, body, { withCredentials: true, headers: this.headers() });
  }
  patchCategory(id: string, body: { expectedVersion: string; name: string; sortOrder: number; isActive: boolean; showInNav: boolean }) {
    return this.http.patch<{ id: string; version: string }>(`${this.taxonomyBase}/categories/${encodeURIComponent(id)}`, body, { withCredentials: true, headers: this.headers() });
  }
  /** Only empty rows can be deleted: a parent category without categories, a category no product uses. */
  deleteGroup(id: string, expectedVersion: string) {
    return this.http.delete<{ id: string; deleted: boolean }>(`${this.taxonomyBase}/groups/${encodeURIComponent(id)}`, { body: { expectedVersion }, withCredentials: true, headers: this.headers() });
  }
  deleteCategory(id: string, expectedVersion: string) {
    return this.http.delete<{ id: string; deleted: boolean }>(`${this.taxonomyBase}/categories/${encodeURIComponent(id)}`, { body: { expectedVersion }, withCredentials: true, headers: this.headers() });
  }
  families(query: { divisionId?: string; categoryId?: string; status?: string; productKind?: 'fixed_physical' | 'service'; channel?: 'public'; q?: string; page?: number; limit?: number } = {}) {
    const params: Record<string, string> = {};
    if (query.divisionId) params['divisionId'] = query.divisionId;
    if (query.categoryId) params['categoryId'] = query.categoryId;
    if (query.status) params['status'] = query.status;
    if (query.productKind) params['productKind'] = query.productKind;
    if (query.channel) params['channel'] = query.channel;
    if (query.q) params['q'] = query.q;
    if (query.page) params['page'] = String(query.page);
    if (query.limit) params['limit'] = String(query.limit);
    return this.http.get<{ items: AdminFamily[]; total: string; page: number; limit: number }>(`${this.base}/families`, { params, withCredentials: true });
  }
  family(id: string) {
    return this.http.get<AdminFamily>(`${this.base}/families/${encodeURIComponent(id)}`, { withCredentials: true });
  }
  uploadAsset(file: File) {
    const data = new FormData();
    data.append('image', file, file.name);
    return this.http.post<{ assetId: string; status: string }>(`${this.base}/assets`, data, { withCredentials: true, headers: this.headers() });
  }
  createFamily(body: { name: string; description: string; divisionId: string; categoryId: string; mainAssetId: string; status: 'draft'; productKind: 'fixed_physical'; skus: SkuInput[] }) {
    return this.http.post<AdminFamily>(`${this.base}/families`, body, { withCredentials: true, headers: this.headers() });
  }
  patchFamily(id: string, body: { expectedVersion: string; name?: string; description?: string; mainAssetId?: string; contentLayout?: ContentLayout | null }) {
    return this.http.patch<AdminFamily>(`${this.base}/families/${encodeURIComponent(id)}`, body, { withCredentials: true, headers: this.headers() });
  }
  /** Move a product (and all its options) to another category; see the editor for the allowed moves. */
  moveCategory(id: string, body: { expectedVersion: string; divisionId: string; categoryId: string }) {
    return this.http.put<AdminFamily>(`${this.base}/families/${encodeURIComponent(id)}/category`, body, { withCredentials: true, headers: this.headers() });
  }
  setFamilyStatus(id: string, body: { expectedVersion: string; status: 'active' | 'inactive' }) {
    return this.http.patch<AdminFamily>(`${this.base}/families/${encodeURIComponent(id)}/status`, body, { withCredentials: true, headers: this.headers() });
  }
  setFamilyMedia(id: string, body: { expectedVersion: string; assetIds: string[] }) {
    return this.http.put<AdminFamily>(`${this.base}/families/${encodeURIComponent(id)}/media`, body, { withCredentials: true, headers: this.headers() });
  }
  addSku(familyId: string, body: { expectedFamilyVersion: string; sku: SkuInput }) {
    return this.http.post<AdminFamily>(`${this.base}/families/${encodeURIComponent(familyId)}/skus`, body, { withCredentials: true, headers: this.headers() });
  }
  patchSku(familyId: string, skuId: string, body: SkuInput & { expectedSkuVersion: string; expectedFamilyVersion: string }) {
    return this.http.patch<AdminFamily>(`${this.base}/families/${encodeURIComponent(familyId)}/skus/${encodeURIComponent(skuId)}`, body, { withCredentials: true, headers: this.headers() });
  }
  reorder(familyId: string, expectedVersion: string, skuIds: string[]) {
    return this.http.put<AdminFamily>(`${this.base}/families/${encodeURIComponent(familyId)}/sku-order`, { expectedVersion, skuIds }, { withCredentials: true, headers: this.headers() });
  }
  adjustStock(skuId: string, expectedStockVersion: string, delta: number, reason: string) {
    return this.http.post<{ skuId: string; before: number; after: number; stockVersion: string }>(`${this.base}/skus/${encodeURIComponent(skuId)}/stock-adjustments`, { expectedStockVersion, delta, reason }, { withCredentials: true, headers: this.headers() });
  }
  // ---- points-mall products (family + points-only SKU + offer) ----
  mallProducts() {
    return this.http.get<{ items: MallProduct[] }>(`${this.base}/mall-products`, { withCredentials: true });
  }
  createMallProduct(body: { name: string; description: string; categoryId: string; mainAssetId: string; pointsCost: number; perOrderLimit: number; stock: number; active: boolean; minTier?: 'white' | 'blue' | 'red' }) {
    return this.http.post<{ familyId: string; skuId: string; name: string }>(`${this.base}/mall-products`, body, { withCredentials: true, headers: this.headers() });
  }
  updateMallOffer(skuId: string, body: { expectedOfferVersion: string; pointsCost: number; perOrderLimit: number; active: boolean; minTier?: 'white' | 'blue' | 'red' }) {
    return this.http.put<{ skuId: string; offerVersion: string }>(`${this.base}/mall-products/${encodeURIComponent(skuId)}/offer`, body, { withCredentials: true, headers: this.headers() });
  }
}
