import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { ProductLayout } from '../shared/product-content';
export interface ProductTemplate {
  id: string;
  name: string;
  layout: ProductLayout;
}
@Injectable({ providedIn: 'root' })
export class ProductTemplates {
  private http = inject(HttpClient);
  private url = environment.adminApiUrl + '/products/content-templates';
  list() {
    return this.http.get<{ items: ProductTemplate[] }>(this.url, { withCredentials: true });
  }
  save(name: string, layout: ProductLayout) {
    return this.http.post<ProductTemplate>(this.url, { name, layout }, { withCredentials: true });
  }
  remove(id: string) {
    return this.http.delete(this.url + '/' + encodeURIComponent(id), { withCredentials: true });
  }
}
