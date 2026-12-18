import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
export interface HomeBanner {
  id: string;
  image: string;
  alt: string;
  sortOrder: number;
  active: boolean;
  version: number;
  /** 後台: bytes of an uploaded picture saved before compression (null when fine). */
  largeBytes?: number | null;
}
const BANNER_CACHE = 'home-banners';
export const DEFAULT_HOME_BANNERS: HomeBanner[] = [
  ...[1, 2, 3, 4].map((n) => ({
    id: String(n),
    image: `2026海報(${n}).webp`,
    alt: `承檍品牌主視覺 ${n}`,
    sortOrder: n * 10,
    active: true,
    version: 1,
  })),
  { id: '5', image: '海鑽石KV.jpg', alt: '海鑽石系列', sortOrder: 50, active: true, version: 1 },
];
@Injectable({ providedIn: 'root' })
export class HomeBannerService {
  private http = inject(HttpClient);
  /**
   * The banners the home page showed last time (kept in this browser), so a returning visitor's first picture is
   * the right one at once instead of a default that is then swapped (and downloaded twice). Null on a first visit.
   */
  remembered(): HomeBanner[] | null {
    try {
      const v = JSON.parse(localStorage.getItem(BANNER_CACHE) || 'null');
      return Array.isArray(v) && v.length && v.every((b) => b && typeof b.id === 'string' && typeof b.image === 'string') ? v : null;
    } catch { return null; }
  }
  remember(items: HomeBanner[]) {
    try { localStorage.setItem(BANNER_CACHE, JSON.stringify(items.slice(0, 12).map(({ id, image, alt }) => ({ id, image, alt })))); } catch { /* private mode */ }
  }
  publicList() {
    return this.http.get<{ items: HomeBanner[] }>(`${environment.apiUrl}/home-banners`);
  }
  list() {
    return this.http.get<{ items: HomeBanner[] }>(`${environment.adminApiUrl}/home-banners`, {
      withCredentials: true,
    });
  }
  save(
    data: { alt: string; sortOrder: number; active: boolean },
    original: HomeBanner | null,
    image: File | null,
  ) {
    const body = new FormData();
    body.set('alt', data.alt);
    body.set('sortOrder', String(data.sortOrder));
    body.set('active', String(data.active));
    if (image) body.set('image', image);
    if (original) body.set('version', String(original.version));
    const url = `${environment.adminApiUrl}/home-banners`;
    return original
      ? this.http.put(`${url}/${original.id}`, body, { withCredentials: true })
      : this.http.post(url, body, { withCredentials: true });
  }
  remove(row: HomeBanner) {
    return this.http.delete(`${environment.adminApiUrl}/home-banners/${row.id}`, {
      body: { version: row.version },
      withCredentials: true,
    });
  }
  reorder(rows: HomeBanner[]) {
    return this.http.put<{ items: { id: string; sortOrder: number; version: number }[] }>(
      `${environment.adminApiUrl}/home-banners/reorder`,
      {
        items: rows.map(({ id, version }) => ({ id, version })),
      },
      { withCredentials: true },
    );
  }
  imageUrl(image: string) {
    // 資料庫裡的內建海報仍記為舊的 .png 檔名，改指向壓縮後的 .webp
    if (/^2026海報\([1-4]\)\.png$/.test(image)) image = image.replace(/\.png$/, '.webp');
    if (DEFAULT_HOME_BANNERS.some((b) => b.image === image)) return '/' + image;
    if (/^data:image\/(png|jpeg|webp);base64,/.test(image)) return image;
    return /^home-banners\/[a-zA-Z0-9_.-]+$/.test(image)
      ? `${environment.imageUrl}/uploads/${image}`
      : '';
  }
}
