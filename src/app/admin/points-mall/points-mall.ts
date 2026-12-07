import { fadingNotice } from '../admin-notice';
﻿import {
  Component,
  DestroyRef,
  ViewChild,
  ElementRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AdminState, adminReadError } from '../admin-state';
import { HttpClient } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { PointsService } from '../../services/points';
import { POINTS_MALL_SHIPPING_UI } from '../../services/points-mall-shipping';
import { environment } from '../../../enviroments/enviroment';
export interface MallSetting {
  productId: string;
  name: string;
  description?: string;
  image?: string;
  stock: number;
  fulfillmentType?: string;
  pointsCost: number;
  status: string;
  perOrderLimit: number;
  shippingMode: string;
  shippingFee: number | null;
  freeShippingMinPoints: number | null;
  startsAt: string | null;
  endsAt: string | null;
}
@Component({
  selector: 'app-admin-points-mall',
  imports: [AdminState, FormsModule, RouterLink],
  templateUrl: './points-mall.html',
  styleUrl: './points-mall.css',
})
export class AdminPointsMall {
  readonly shippingUI = inject(POINTS_MALL_SHIPPING_UI);
  private http = inject(HttpClient);
  private points = inject(PointsService);
  private base = environment.adminApiUrl + '/points';
  @ViewChild('mallDialog') set dialog(ref: ElementRef<HTMLDialogElement> | undefined) {
    if (ref)
      queueMicrotask(() => {
        if (ref.nativeElement.isConnected && !ref.nativeElement.open) ref.nativeElement.showModal();
      });
  }
  items = signal<MallSetting[]>([]);
  legacy = signal<any[] | null>(null);
  search = signal('');
  statusFilter = signal('');
  clearFilters() {
    this.search.set('');
    this.statusFilter.set('');
    this.load();
  }
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();
  editor = signal(false);
  uncertain = signal(false);
  original: MallSetting | null = null;
  draft: any = {};
  start = '';
  end = '';
  imageFile: File | null = null;
  imagePreview = signal('');
  imageUrl(image?: string) {
    return image
      ? /^data:image\/(png|jpeg|webp);base64,/.test(image)
        ? image
        : environment.imageUrl + '/uploads/' + image
      : '';
  }
  clearImage() {
    if (this.imagePreview().startsWith('blob:')) URL.revokeObjectURL(this.imagePreview());
    this.imageFile = null;
    this.imagePreview.set('');
  }
  selectImage(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */
    ) {
      this.error.set('請選擇 40 MB 以內的 PNG、JPEG 或 WebP 圖片（過大的圖片會自動縮小）。');
      input.value = '';
      return;
    }
    this.clearImage();
    this.imageFile = file;
    const reader = new FileReader();
    reader.onload = () => {
      if (this.imageFile === file) this.imagePreview.set(String(reader.result));
    };
    reader.onerror = () => {
      if (this.imageFile === file) this.error.set('圖片讀取失敗，請重新選擇。');
    };
    reader.readAsDataURL(file);
    this.error.set('');
  }
  filtered = computed(() => {
    const q = this.search().trim().toLowerCase();
    return this.items().filter(
      (i) =>
        (!this.statusFilter() || i.status === this.statusFilter()) &&
        (!q || i.productId === q.replace(/^#/, '') || i.name.toLowerCase().includes(q)),
    );
  });
  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearImage());
    this.points.watchIdentity(() => {
      this.items.set([]);
      this.legacy.set(null);
      this.editor.set(false);
      this.draft = {};
      this.clearImage();
      this.original = null;
      this.loading.set(false);
      this.saving.set(false);
      this.error.set('身分已變更，請重新登入管理帳號。');
    }, inject(DestroyRef));
  }
  ngOnInit() {
    this.load();
  }
  failure(e: any) {
    if (e?.status === 401 || e?.status === 403) return adminReadError(e, '商城設定');
    return e?.status === 503 &&
      (e?.error?.enabled === false || e?.error?.code === 'POINTS_DISABLED')
      ? '商城設定服務尚未開放，未儲存任何變更。'
      : e?.error?.message || '無法讀取或儲存商城商品，請重試。';
  }
  load(id = '') {
    this.loading.set(true);
    this.error.set('');
    this.points
      .scoped(
        this.http.get<{ items: MallSetting[] }>(this.base + '/items', {
          params: id ? { product_id: id } : {},
          withCredentials: true,
        }),
      )
      .subscribe({
        next: (r) => {
          this.items.set(r.items);
          this.loading.set(false);
        },
        error: (e) => {
          this.loading.set(false);
          this.error.set(this.failure(e));
        },
      });
  }
  lookupId() {
    const id = this.search().trim().replace(/^#/, '');
    if (!/^[1-9]\d*$/.test(id)) {
      this.error.set('請輸入商城商品編號。');
      return;
    }
    this.load(id);
  }
  loadLegacy() {
    this.points
      .scoped(
        this.http.get<{ items: any[] }>(this.base + '/legacy-items', { withCredentials: true }),
      )
      .subscribe({
        next: (r) => this.legacy.set(r.items),
        error: (e) => this.error.set(this.failure(e)),
      });
  }
  local(v: string | null) {
    return v
      ? new Date(v)
          .toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' })
          .replace(' ', 'T')
          .slice(0, 16)
      : '';
  }
  open(item?: MallSetting) {
    if (this.saving()) return;
    this.error.set('');
    this.message.set('');
    if (item && (!Object.hasOwn(item, 'startsAt') || !Object.hasOwn(item, 'endsAt'))) {
      this.error.set('缺少完整期間，請重新載入後再編輯。');
      return;
    }
    this.uncertain.set(false);
    this.clearImage();
    this.imagePreview.set(this.imageUrl(item?.image));
    this.original = item ? { ...item } : null;
    this.draft = item
      ? {
          ...item,
          description: item.description || '',
          fulfillmentType: item.fulfillmentType || 'manual_review',
          stockReason: '',
          shippingMode:
            item.shippingMode === 'threshold_free' ? 'free_over_points' : item.shippingMode,
        }
      : {
          name: '',
          description: '',
          stock: 0,
          stockReason: '',
          fulfillmentType: 'manual_review',
          pointsCost: null,
          perOrderLimit: null,
          status: 'draft',
          shippingMode: 'restricted',
          shippingFee: null,
          freeShippingMinPoints: null,
        };
    this.start = this.local(item?.startsAt || null);
    this.end = this.local(item?.endsAt || null);
    this.editor.set(true);
  }
  changeStatus(item: MallSetting) {
    this.open(item);
    if (this.editor()) this.draft.status = item.status === 'active' ? 'paused' : 'active';
  }
  close() {
    if (!this.saving()) {
      this.editor.set(false);
      this.clearImage();
    }
  }
  cancel(event: Event) {
    if (this.saving()) event.preventDefault();
    else this.close();
  }
  iso(v: string, key: 'startsAt' | 'endsAt') {
    if (!v) return null;
    const old = this.original?.[key];
    return old && v === this.local(old) ? old : new Date(v + ':00+08:00').toISOString();
  }
  save() {
    if (this.saving() || this.uncertain()) return;
    this.error.set('');
    const d = this.draft;
    if (
      !d.name?.trim() ||
      d.name.trim().length > 100 ||
      !Number.isSafeInteger(d.stock) ||
      d.stock < 0 ||
      d.stock > 2147483647 ||
      !Number.isSafeInteger(d.pointsCost) ||
      d.pointsCost < 1 ||
      !Number.isSafeInteger(d.perOrderLimit) ||
      d.perOrderLimit < 1 ||
      d.perOrderLimit > 99
    ) {
      this.error.set('請填寫名稱、非負整數庫存、正整數點數與 1～99 件上限。');
      return;
    }
    if ((this.original ? d.stock !== this.original.stock : d.stock > 0) && !d.stockReason?.trim()) {
      this.error.set('請填寫商城庫存配置或調整原因。');
      return;
    }
    let startsAt, endsAt;
    try {
      startsAt = this.iso(this.start, 'startsAt');
      endsAt = this.iso(this.end, 'endsAt');
    } catch {
      this.error.set('日期無效。');
      return;
    }
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      this.error.set('結束時間須晚於開始時間。');
      return;
    }
    const mode = d.shippingMode;
    const data: any = {
      name: d.name.trim(),
      description: d.description || '',
      stock: d.stock,
      stockReason: d.stockReason || '',
      fulfillmentType: d.fulfillmentType,
      pointsCost: d.pointsCost,
      perOrderLimit: d.perOrderLimit,
      status: d.status,
      shippingMode: mode,
      shippingFee: ['fixed', 'free_over_points'].includes(mode) ? d.shippingFee : null,
      freeShippingMinPoints: mode === 'free_over_points' ? d.freeShippingMinPoints : null,
      startsAt,
      endsAt,
    };
    if (this.original) data.expectedStock = this.original.stock;
    const url = this.base + '/catalog';
    let payload: typeof data | FormData = data;
    if (this.imageFile) {
      payload = new FormData();
      payload.append('data', JSON.stringify(data));
      payload.append('image', this.imageFile);
    }
    this.saving.set(true);
    this.points
      .scoped(
        this.original
          ? this.http.put(url + '/' + this.original.productId, payload, { withCredentials: true })
          : this.http.post(url, payload, { withCredentials: true }),
      )
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editor.set(false);
          this.clearImage();
          this.message.set('商城商品與專屬庫存已儲存；一般商品未變更。');
          this.load();
        },
        error: (e) => {
          this.saving.set(false);
          if (e.status === 0 || e.error?.code === 'POINTS_COMMIT_UNKNOWN') {
            this.uncertain.set(true);
            this.error.set(
              '儲存結果不明，不會自動重送。請關閉表單並先查詢商城列表或交由管理者核對。',
            );
          } else this.error.set(this.failure(e));
        },
      });
  }
}
