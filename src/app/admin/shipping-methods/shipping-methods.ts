import { fadingNotice } from '../admin-notice';
import { Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../enviroments/enviroment';

// Admin-managed shipping methods. Orders keep the method, fee and destination they were placed with,
// so edits here only affect new checkouts. Methods are switched off, never deleted.
export interface ShippingMethod {
  code: string;
  label: string;
  destination: 'address' | 'store';
  fee: string;
  forGeneral: boolean;
  forPointsMall: boolean;
  active: boolean;
  sortOrder: number;
  version: string;
  /** 綠界物流 service linked to this method (null = shipped by hand). */
  ecpaySubtype?: EcpayService | null;
}
export type EcpayService = 'UNIMARTC2C' | 'FAMIC2C' | 'HILIFEC2C' | 'TCAT' | 'POST';
export const ECPAY_SERVICES: { value: EcpayService; label: string; destination: 'address' | 'store' }[] = [
  { value: 'UNIMARTC2C', label: '7-ELEVEN 交貨便', destination: 'store' },
  { value: 'FAMIC2C', label: '全家店到店', destination: 'store' },
  { value: 'HILIFEC2C', label: '萊爾富店到店', destination: 'store' },
  { value: 'TCAT', label: '黑貓宅急便', destination: 'address' },
  { value: 'POST', label: '中華郵政', destination: 'address' },
];
export const ecpayLabel = (v: string | null | undefined) => ECPAY_SERVICES.find((s) => s.value === v)?.label ?? '';
interface Draft {
  code: string; label: string; destination: 'address' | 'store'; fee: number | null;
  forGeneral: boolean; forPointsMall: boolean; active: boolean; sortOrder: number; ecpaySubtype: EcpayService | '';
}
const blank = (sortOrder = 0): Draft => ({ code: '', label: '', destination: 'address', fee: null,
  forGeneral: true, forPointsMall: true, active: true, sortOrder, ecpaySubtype: '' });
// The channels the company asked for at launch; offered once when the list is empty.
const SUGGESTED: Draft[] = [
  { code: 'seven_eleven', label: '7-11', destination: 'store', fee: 60, forGeneral: true, forPointsMall: true, active: true, sortOrder: 1, ecpaySubtype: '' },
  { code: 'family_mart', label: '全家', destination: 'store', fee: 60, forGeneral: true, forPointsMall: true, active: true, sortOrder: 2, ecpaySubtype: '' },
  { code: 'post', label: '郵局', destination: 'address', fee: 80, forGeneral: true, forPointsMall: true, active: true, sortOrder: 3, ecpaySubtype: '' },
  { code: 'home_delivery', label: '黑貓', destination: 'address', fee: 130, forGeneral: true, forPointsMall: true, active: true, sortOrder: 4, ecpaySubtype: '' },
  { code: 'e_can', label: '宅配通', destination: 'address', fee: 130, forGeneral: true, forPointsMall: true, active: true, sortOrder: 5, ecpaySubtype: '' },
];

@Component({
  selector: 'app-admin-shipping-methods',
  imports: [FormsModule],
  templateUrl: './shipping-methods.html',
  styleUrl: './shipping-methods.css',
})
export class ShippingMethods {
  private http = inject(HttpClient);
  private base = environment.apiUrl + '/admin/shipping-methods';
  rows = signal<ShippingMethod[]>([]);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();
  formError = signal('');
  editing = signal<ShippingMethod | null>(null);
  formOpen = signal(false);
  draft: Draft = blank();
  /** Whether 綠界物流 is switched on in the API's settings (stage = ECPay's test environment). */
  ecpay = signal<{ enabled: boolean; mode?: string; reason?: string } | null>(null);
  readonly ecpayLabel = ecpayLabel;
  /** Services that fit the method's destination. */
  ecpayChoices() { return ECPAY_SERVICES.filter((s) => s.destination === this.draft.destination); }
  onDestination() { if (this.draft.ecpaySubtype && !this.ecpayChoices().some((s) => s.value === this.draft.ecpaySubtype)) this.draft.ecpaySubtype = ''; }
  hasEcpayMethods() { return this.rows().some((m) => !!m.ecpaySubtype); }

  ngOnInit() { this.load(); }
  load() {
    this.loading.set(true);
    this.error.set('');
    this.http.get<{ items: ShippingMethod[]; ecpay?: { enabled: boolean; mode?: string; reason?: string } }>(this.base).subscribe({
      next: (r) => { this.rows.set(r.items ?? []); this.ecpay.set(r.ecpay ?? null); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '配送方式載入失敗'); },
    });
  }
  feeLabel(fee: string) { return `NT$ ${Number(fee).toLocaleString('zh-TW')}`; }
  channels(m: ShippingMethod) {
    return [m.forGeneral && '一般商品', m.forPointsMall && '點數商城'].filter(Boolean).join('、') || '未開放';
  }
  startCreate() {
    this.editing.set(null);
    this.draft = blank(Math.max(0, ...this.rows().map((r) => r.sortOrder)) + 1);
    this.formError.set('');
    this.message.set('');
    this.formOpen.set(true);
  }
  startEdit(m: ShippingMethod) {
    this.editing.set(m);
    this.draft = { code: m.code, label: m.label, destination: m.destination, fee: Number(m.fee),
      forGeneral: m.forGeneral, forPointsMall: m.forPointsMall, active: m.active, sortOrder: m.sortOrder, ecpaySubtype: m.ecpaySubtype ?? '' };
    this.formError.set('');
    this.message.set('');
    this.formOpen.set(true);
  }
  cancel() { this.formOpen.set(false); this.editing.set(null); }
  private localErrors(d: Draft, create: boolean): string {
    if (create && !/^[a-z][a-z0-9_]{1,31}$/.test(d.code)) return '代碼須為 2～32 字的英文小寫、數字或底線，並以英文字母開頭。';
    if (!d.label.trim() || d.label.trim().length > 50) return '請輸入 1～50 字的名稱。';
    if (d.fee === null || !Number.isInteger(d.fee) || d.fee < 0 || d.fee > 100000) return '運費須為 0～100000 的整數。';
    if (!Number.isInteger(d.sortOrder) || d.sortOrder < 0 || d.sortOrder > 9999) return '排序須為 0～9999 的整數。';
    return '';
  }
  save() {
    const d = this.draft, current = this.editing(), create = !current;
    const problem = this.localErrors(d, create);
    if (problem) { this.formError.set(problem); return; }
    const common = { label: d.label.trim(), fee: d.fee!, forGeneral: d.forGeneral, forPointsMall: d.forPointsMall,
      active: d.active, sortOrder: d.sortOrder, ecpaySubtype: d.ecpaySubtype || null };
    const request = create
      ? this.http.post<{ item: ShippingMethod }>(this.base, { code: d.code, destination: d.destination, ...common })
      : this.http.put<{ item: ShippingMethod }>(`${this.base}/${encodeURIComponent(current!.code)}`, { ...common, expectedVersion: current!.version });
    this.saving.set(true);
    this.formError.set('');
    request.subscribe({
      next: (r) => {
        this.saving.set(false);
        this.formOpen.set(false);
        this.editing.set(null);
        this.message.set(`已儲存「${r.item.label}」。新的設定只影響之後的結帳，既有訂單不變。`);
        this.load();
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.formError.set(e.error?.message || '儲存失敗，請稍後再試');
        if (e.status === 409 && e.error?.code === 'SHIPPING_METHOD_VERSION_CONFLICT') this.load();
      },
    });
  }
  // One click on an empty list: create the launch channels (each still editable afterwards).
  createSuggested() {
    this.saving.set(true);
    this.error.set('');
    const queue = [...SUGGESTED];
    const next = () => {
      const d = queue.shift();
      if (!d) { this.saving.set(false); this.message.set('已建立預設配送方式，可再逐一調整。'); this.load(); return; }
      const { code, destination, ecpaySubtype: _manual, ...rest } = d;
      this.http.post(this.base, { code, destination, ...rest, fee: d.fee! }).subscribe({
        next: () => next(),
        error: (e: HttpErrorResponse) => {
          this.saving.set(false);
          this.error.set(e.error?.message || '建立預設配送方式失敗');
          this.load();
        },
      });
    };
    next();
  }
}
