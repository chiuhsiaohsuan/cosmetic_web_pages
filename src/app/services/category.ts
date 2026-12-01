import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
export interface ProductCategory {
  division_slug?: string;
  id: number;
  name: string;
  slug: string;
  sort_order: number;
  is_active: boolean;
  show_in_nav: boolean;
  product_count?: number;
  created_at?: string;
  updated_at?: string;
  group_id?: number | null;
  group_name?: string | null;
  group_slug?: string | null;
  group_is_active?: boolean | number;
  group_show_in_nav?: boolean | number;
  group_sort_order?: number;
}
export interface CategoryGroup {
  division_slug?: string;
  id: number; name: string; slug: string; sort_order: number;
  is_active: boolean; show_in_nav: boolean; category_count?: number;
}
@Injectable({ providedIn: 'root' })
export class CategoryService {
  private http = inject(HttpClient);
  groups(admin = false) {
    return this.http.get<CategoryGroup[]>(`${admin ? environment.adminApiUrl : environment.apiUrl}/product-category-groups`, { withCredentials: admin });
  }
  groupBySlug(slug: string) {
    return this.http.get<CategoryGroup>(`${environment.apiUrl}/product-category-groups/${encodeURIComponent(slug)}`);
  }
  saveGroup(row: Partial<CategoryGroup>) {
    const url = `${environment.adminApiUrl}/product-category-groups`;
    return row.id ? this.http.put(url + '/' + row.id, row, {withCredentials:true}) : this.http.post(url,row,{withCredentials:true});
  }
  deleteGroup(id: number) {
    return this.http.delete(`${environment.adminApiUrl}/product-category-groups/${id}`, {withCredentials:true});
  }
  // No permanent cache: refresh/navigation requests read the canonical server data.
  list() {
    return this.http.get<ProductCategory[]>(`${environment.apiUrl}/product-categories`);
  }
  bySlug(slug: string) {
    return this.http.get<ProductCategory>(
      `${environment.apiUrl}/product-categories/${encodeURIComponent(slug)}`,
    );
  }
  adminList() {
    return this.http.get<ProductCategory[]>(`${environment.adminApiUrl}/product-categories`, {
      withCredentials: true,
    });
  }
  save(row: Partial<ProductCategory>) {
    const url = `${environment.adminApiUrl}/product-categories`;
    return row.id
      ? this.http.put(url + '/' + row.id, row, { withCredentials: true })
      : this.http.post(url, row, { withCredentials: true });
  }
  unmapped() {
    return this.http.get<{ id: number; name: string; category: string | null }[]>(
      `${environment.adminApiUrl}/product-categories/unmapped`,
      { withCredentials: true },
    );
  }
  delete(id: number) {
    return this.http.delete(`${environment.adminApiUrl}/product-categories/${id}`, {
      withCredentials: true,
    });
  }
}
