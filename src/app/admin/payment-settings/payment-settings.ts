import { fadingNotice } from '../admin-notice';
import { Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';
import { dialogs } from '../../shared/dialog';

/**
 * 付款方式 (schema 068): switch each way to pay on or off for new checkouts. The server environment still decides what
 * can work at all (綠界金流 / 綠界物流 enabled with valid keys); a method switched on here but not available there stays
 * closed, with the reason shown. Orders already placed keep the method they were placed with.
 */
export interface PaymentSetting {
  method: 'bank_transfer' | 'Credit' | 'ATM' | 'CVS' | 'cash_on_delivery';
  name: string;
  enabled: boolean;
  available: boolean;
  reason: string | null;
  active: boolean;
  version: string | null;
  updatedAt: string | null;
}
const NOTES: Record<PaymentSetting['method'], string> = {
  bank_transfer: '匯款到公司帳戶後回報，由後台核對入帳',
  Credit: '綠界付款頁刷卡，付款完成自動確認',
  ATM: '取得 ATM 虛擬帳號，繳費後自動確認',
  CVS: '取得超商繳費代碼，繳費後自動確認',
  cash_on_delivery: '綠界物流超商取貨時付款；只限一般商品、超商取貨、NT$ 20,000 以內',
};

@Component({
  selector: 'app-admin-payment-settings',
  templateUrl: './payment-settings.html',
  styleUrl: './payment-settings.css',
})
export class PaymentSettings {
  private http = inject(HttpClient);
  private base = environment.apiUrl + '/commerce/admin/payment-settings';
  readonly notes = NOTES;
  rows = signal<PaymentSetting[]>([]);
  ready = signal(true);
  loading = signal(false);
  saving = signal<string | null>(null);
  error = signal('');
  message = fadingNotice();

  constructor() { this.load(); }

  load() {
    this.loading.set(true);
    this.error.set('');
    this.http.get<{ ready: boolean; items: PaymentSetting[] }>(this.base).subscribe({
      next: (r) => { this.rows.set(r.items || []); this.ready.set(r.ready !== false); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '付款方式載入失敗'); },
    });
  }

  /** What a member sees now: 開放 (on and available), 已關閉 (switched off), 無法使用 (on, but the environment is not ready). */
  state(r: PaymentSetting): 'active' | 'disabled' | 'blocked' {
    return r.active ? 'active' : r.enabled ? 'blocked' : 'disabled';
  }
  stateLabel(r: PaymentSetting) { return { active: '開放中', disabled: '已關閉', blocked: '無法使用' }[this.state(r)]; }

  async toggle(r: PaymentSetting) {
    if (this.saving() || !this.ready()) return;
    const next = !r.enabled;
    const others = this.rows().filter((x) => x.method !== r.method && x.active && x.method !== 'cash_on_delivery');
    const warn = !next && !others.length ? '\n\n關閉後將沒有可用的預付方式，會員只能選擇超商取貨付款或無法結帳。' : '';
    if (!(await dialogs.confirm(`${next ? '開啟' : '關閉'}「${r.name}」？只影響之後的結帳，已成立的訂單不受影響。${warn}`,
      { title: next ? '開啟付款方式' : '關閉付款方式', okText: next ? '開啟' : '關閉' }))) return;
    this.saving.set(r.method);
    this.http.put<{ ready: boolean; items: PaymentSetting[] }>(this.base, { method: r.method, enabled: next, version: r.version }).subscribe({
      next: (res) => {
        this.rows.set(res.items || []);
        this.saving.set(null);
        this.message.set(`已${next ? '開啟' : '關閉'}「${r.name}」`);
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(null);
        if (e.status === 409) this.load();
        this.error.set(e.error?.message || '儲存失敗，請稍後再試');
      },
    });
  }
}
