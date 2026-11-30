import { Injectable, inject } from '@angular/core';
import { BUSINESS_DEMO } from '../shared/business-divisions';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';


@Injectable({
  providedIn: 'root'
})
export class ProductService {
  private businessDemo=inject(BUSINESS_DEMO);

  // 一般商品 API
  private apiUrl = `${environment.apiUrl}/products`;

  // 後台商品 API
  private adminApiUrl = `${environment.adminApiUrl}/products`;


  constructor(
    private http: HttpClient
  ) {}


  getImageUrl(path: string) {
    if(this.businessDemo&&/^(data:image\/(png|jpeg|webp);base64,|blob:)/.test(path))return path;
    return `${environment.imageUrl}/uploads/${path}`;
  }


  getDetailImages(productId: number) {

    return this.http.get<any[]>(
      `${this.apiUrl}/${productId}/detail-images`
    );

  }

  // =====================
  // 前台商品
  // =====================
  getProducts() {

    return this.http.get<any[]>(
      this.apiUrl
    );

  }

  getProductById(id: number) {

    return this.http.get<any>(
      `${this.apiUrl}/${id}`
    );

  }

  getRecommendedProducts(skinType: string) {

    return this.http.get<any[]>(
      `${this.apiUrl}/recommend`,
      {
        params: {
          skinType
        }
      }
    );

  }
  // =====================
  // 後台商品管理
  // =====================

  getAdminProducts(
    page: number = 1,
    limit: number = 10,
    search: string = '',
    category: string = '',
    status: string = '',
    groupId: string = '',
    productId: string = '',
    divisionSlug: string = '',
    skuCode: string = ''
  ) {
    const idFilter=productId.trim();
    const idQuery=skuCode.trim() ? '&product_code='+encodeURIComponent(skuCode.trim()) : idFilter ? '&'+(idFilter.startsWith('#')?'product_id':'product_code')+'='+encodeURIComponent(idFilter.startsWith('#')?idFilter.slice(1):idFilter) : '';
    return this.http.get<any>(
      `${this.adminApiUrl}?page=${page}&limit=${limit}&search=${encodeURIComponent(search)}&category=${encodeURIComponent(category)}&status=${encodeURIComponent(status)}&group_id=${encodeURIComponent(groupId)}${idQuery}${this.businessDemo&&divisionSlug?'&division='+encodeURIComponent(divisionSlug):''}`,
      {
        withCredentials: true
      }
    );

  }
  getProductSkinTypes(productId: number) {

    return this.http.get<any[]>(
      `${this.adminApiUrl}/${productId}/skin-types`,
      {
        withCredentials: true
      }
    );

  }

  getProductCategories() {

    return this.http.get<string[]>(
      `${this.adminApiUrl}/categories`,
      {
        withCredentials: true
      }
    );

  }

  getProduct(id: number) {

    return this.http.get<any>(
      `${this.adminApiUrl}/${id}`,
      {
        withCredentials: true
      }
    );

  }

  addProduct(formData: FormData) {

    return this.http.post<{
      id: number
    }>(
      `${this.adminApiUrl}`,
      formData,
      {
        withCredentials: true
      }
    );

  }

  uploadDetailImages(
    productId: number,
    images: File[],
    retainedImages?: string[],
    expectedImages?: string[]
  ) {

    const formData = new FormData();
    if(retainedImages)formData.append('retained_images',JSON.stringify(retainedImages));
    if(expectedImages)formData.append('expected_images',JSON.stringify(expectedImages));

    images.forEach((img, index) => {

      console.log(
        '送出圖片:',
        img.name,
        img.size
      );

      formData.append(
        'images',
        img,
        img.name
      );

      // 順序由預覽清單的索引決定，後端會以此寫入 sort_order。
      formData.append('sortOrders', String(index + 1));

    });

    return this.http.put(
      `${this.adminApiUrl}/${productId}/detail-images`,
      formData,
      {
        withCredentials: true
      }
    );

  }

  updateExistingDetailImages(productId: number, images: string[], expectedImages?: string[]) {
    return this.http.put(
      `${this.adminApiUrl}/${productId}/detail-images/order`,
      { images, ...(expectedImages ? {expected_images:expectedImages} : {}) },
      { withCredentials: true },
    );
  }

  updateProduct(
    id: number,
    product: any
  ) {

    return this.http.put(
      `${this.adminApiUrl}/${id}`,
      product,
      {
        withCredentials: true
      }
    );

  }

  disableProduct(id: number) {

    return this.http.put(
      `${this.adminApiUrl}/${id}/status`,
      {},
      {
        withCredentials: true
      }
    );

  }

}
