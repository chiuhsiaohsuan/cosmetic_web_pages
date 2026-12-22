import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { DatePipe } from '@angular/common';
import { AdminOrderService } from '../../services/admin-order';
import { Order } from '../../services/order';
import { dialogs } from '../../shared/dialog';
import { logisticsStage } from './logistics-stage';

import { orderRef } from '../../shared/order-no';
/**
 * 綠界物流 on the admin order page: book the parcel after payment, print the label, refresh the status.
 * ECPay's notices dispatch the order when the carrier has the parcel and keep the shipment's status current.
 */
@Component({
  selector: 'app-admin-logistics-panel',
  imports: [FormsModule, DatePipe],
  template: `
    @if (order().logistics; as l) {
      <div class="logistics-panel" [attr.data-kind]="l.statusKind || (l.booked ? 'booked' : 'none')">
        <div class="logistics-head">
          <h4>綠界物流 · {{ l.carrier }}</h4>
          @if (l.booked) { <span class="logistics-no">{{ numberLabel() }} <strong>{{ l.trackingNumber }}</strong></span> }
        </div>
        @if (steps(); as st) {
          <ol class="logistics-steps" aria-label="綠界出貨進度">
            @for (step of st; track step.label) {
              <li [class.done]="step.done" [class.current]="step.current" [attr.aria-current]="step.current ? 'step' : null">{{ step.label }}</li>
            }
          </ol>
        }
        @if (nextStep()) { <p class="logistics-next"><strong>下一步：</strong>{{ nextStep() }}</p> }
        <dl class="logistics-facts">
          <div><dt>收件人</dt><dd>{{ l.receiverName }} · {{ l.receiverPhone }}</dd></div>
          @if (l.store) { <div><dt>取貨門市</dt><dd>{{ l.store.name }}（{{ l.store.id }}）<small>{{ l.store.address }}</small></dd></div> }
          @else { <div><dt>寄送地址</dt><dd>{{ l.zip }} {{ l.address }}</dd></div> }
          @if (l.status) {
            <div><dt>最新貨態</dt><dd>{{ l.status }}@if (l.statusAt) { <small>{{ l.statusAt | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</small> }</dd></div>
          }
          @if (order().shipments?.[0]; as s) {
            @if (s.shipped_at) { <div><dt>出貨時間</dt><dd>{{ s.shipped_at | date: 'yyyy/MM/dd HH:mm' : '+0800' }}<small>{{ s.source === 'manual' ? '後台手動確認' : '綠界回報交寄後自動確認' }}</small></dd></div> }
            @if (s.delivered_at) { <div><dt>{{ l.storePickup ? '取件時間' : '送達時間' }}</dt><dd>{{ s.delivered_at | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</dd></div> }
          }
        </dl>
        @if (l.notFound) { <p class="logistics-error" role="alert">綠界查無這張物流單（可能是在測試環境建立的），已停止自動更新物流狀態。請到綠界後台確認；按 ↻ 可再查詢一次。</p> }
        @if (l.lastError) { <p class="logistics-error" role="alert">{{ l.needsNewStore ? '上次更換門市失敗' : '上次建立失敗' }}：{{ l.lastError }}</p> }
        @if (l.needsNewStore) {
          <div class="logistics-store-closed" role="alert">
            @if (l.requestedStore; as r) {
              <p class="logistics-error">取件門市已關轉，會員已改選：<strong>{{ r.name }}</strong>（{{ r.id }}）@if (r.address) {<small>{{ r.address }}</small>}</p>
              @if (!l.storeUpdateByApi) { <p class="muted">萊爾富請到綠界廠商後台更新取件門市，完成後按「已在綠界後台更新」。</p> }
              <div class="logistics-actions">
                @if (l.storeUpdateByApi) {
                  <button type="button" class="action-info" (click)="changeStore(false)" [disabled]="!!busy()">{{ busy() === 'store' ? '送出中…' : '向綠界更新取件門市' }}</button>
                }
                <button type="button" class="secondary" (click)="changeStore(true)" [disabled]="!!busy()">已在綠界後台更新</button>
              </div>
            } @else {
              <p class="logistics-error">取件門市已關轉，已通知會員重新選擇門市；會員選好後會顯示在這裡，不需要重新建立物流單。</p>
            }
          </div>
        }

        @if (l.canBook && bookable()) {
            <details class="logistics-edit" [open]="editOpen()">
              <summary (click)="toggleEdit($event)">{{ l.booked ? '重新建立前修改資料' : '修改收件資料（選填）' }}</summary>
              <div class="logistics-grid">
                <label>收件人姓名<input name="lgName" [(ngModel)]="form.receiverName" maxlength="10" /></label>
                <label>手機<input name="lgPhone" [(ngModel)]="form.receiverPhone" maxlength="10" inputmode="tel" /></label>
                @if (l.storePickup) {
                  <label>門市代碼<input name="lgStoreId" [(ngModel)]="form.storeId" maxlength="9" /></label>
                  <label>門市名稱<input name="lgStoreName" [(ngModel)]="form.storeName" maxlength="100" /></label>
                  <label class="wide">門市地址<input name="lgStoreAddress" [(ngModel)]="form.storeAddress" maxlength="200" /></label>
                } @else {
                  <label>郵遞區號<input name="lgZip" [(ngModel)]="form.zip" maxlength="6" inputmode="numeric" /></label>
                  <label class="wide">地址<input name="lgAddress" [(ngModel)]="form.address" maxlength="60" /></label>
                }
              </div>
            </details>
            @if (l.service === 'POST') {
              <label class="logistics-inline"><span>包裹重量（公斤）<span class="req" aria-hidden="true">*</span></span>
                <input name="lgWeight" type="number" min="0.001" max="20" step="0.001" [(ngModel)]="form.weightKg" />
              </label>
            }
            @if (l.service === 'TCAT') {
              <label class="logistics-inline"><span>包裹尺寸</span>
                <select name="lgSpec" [(ngModel)]="form.specification">
                  <option value="0001">60 公分</option><option value="0002">90 公分</option>
                  <option value="0003">120 公分</option><option value="0004">150 公分</option>
                </select>
              </label>
            }
            <div class="logistics-actions">
              <button type="button" class="action-info" (click)="book()" [disabled]="busy()">{{ busy() === 'book' ? '建立中…' : l.booked ? '重新建立物流單' : '建立綠界物流單' }}</button>
            </div>
        }
        @if (l.booked) {
          <div class="logistics-actions">
            <!-- The label is needed only until the parcel is handed over. -->
            @if (!dispatched()) {
              <button type="button" class="secondary" (click)="print()" [disabled]="!!busy()">{{ busy() === 'print' ? '開啟中…' : '列印託運單' }}</button>
            }
            <button type="button" class="secondary refresh-btn" (click)="refresh()" [disabled]="!!busy()" aria-label="更新物流狀態" title="更新物流狀態">{{ busy() === 'refresh' ? '…' : '↻' }}</button>
          </div>
        }
        @if (message()) { <p role="status" class="logistics-message">{{ message() }}</p> }
      </div>
    }
  `,
  styles: `
    .logistics-panel { border: 1px solid #d7e2d3; border-radius: 10px; padding: 14px 16px; margin: 0 0 14px; background: #f8fbf6; display: grid; gap: 10px; }
    .logistics-panel[data-kind='problem'], .logistics-panel[data-kind='returned'] { border-color: #e7c3bb; background: #fdf6f4; }
    .logistics-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
    .logistics-head h4 { margin: 0; font-size: 15px; }
    .logistics-steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin: 0; padding: 0; list-style: none; counter-reset: step; }
    .logistics-steps li { counter-increment: step; padding: 8px 6px; border-radius: 8px; background: #eef2ec; color: #7a857a; font-size: 13px; text-align: center; }
    .logistics-steps li::before { content: counter(step) ' '; font-weight: 600; }
    .logistics-steps li.done { background: #e1ede2; color: #2f6b43; }
    .logistics-steps li.done::before { content: '✓ '; }
    .logistics-steps li.current { background: #2f5a3f; color: #fff; font-weight: 600; }
    .logistics-next { margin: 0; padding: 8px 12px; border-left: 3px solid #2f5a3f; background: #fff; border-radius: 0 6px 6px 0; line-height: 1.6; }
    .logistics-no { font-size: 13px; color: #4d5d52; }
    .logistics-facts { display: grid; gap: 4px; margin: 0; }
    .logistics-facts div { display: grid; grid-template-columns: 5.5em 1fr; gap: 8px; }
    .logistics-facts dt { color: #6b7568; }
    .logistics-facts dd { margin: 0; }
    .logistics-facts small { display: block; color: #6b7568; }
    .logistics-error { margin: 0; color: #a2402f; }
    .logistics-edit summary { cursor: pointer; color: #3f6a4c; }
    .logistics-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; margin-top: 8px; }
    .logistics-grid label { display: grid; gap: 4px; font-size: 13px; }
    .logistics-inline { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 13px; }
    .logistics-inline input, .logistics-inline select { width: 160px; }
    .logistics-grid .wide { grid-column: 1 / -1; }
    .logistics-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
    .logistics-message { margin: 0; }
    .logistics-store-closed { display: grid; gap: 8px; }
    .logistics-store-closed small { display: block; color: #6b7568; }
    @media (max-width: 640px) { .logistics-grid { grid-template-columns: 1fr; } .logistics-steps { grid-template-columns: 1fr 1fr; } }
  `,
})
export class AdminLogisticsPanel {
  order = input.required<Order>();
  /** The order changed (booked, status refreshed): the page reloads it. */
  changed = output<void>();
  private api = inject(AdminOrderService);
  busy = signal<'' | 'book' | 'print' | 'refresh' | 'store'>('');
  message = signal('');
  editOpen = signal(false);
  form = { receiverName: '', receiverPhone: '', storeId: '', storeName: '', storeAddress: '', zip: '', address: '', weightKg: null as number | null, specification: '0001' };
  bookable = computed(() => {
    const o = this.order();
    return (o.order_status === '已成立' || o.order_status === '已出貨') && (o.payment_status === '已付款' || o.payment_method === 'cash_on_delivery');
  });
  dispatched = computed(() => !!this.order().shipments?.[0]?.shipped_at);
  stage = computed(() => logisticsStage(this.order()));
  /** 7-ELEVEN prints a 交貨便代碼, the other stores a 寄件代碼; home delivery has a 託運單號. */
  numberLabel = computed(() => { const l = this.order().logistics; return !l?.storePickup ? '託運單號' : l.service === 'UNIMARTC2C' ? '交貨便代碼' : '寄件代碼'; });
  /** ① 建立物流單 → ② 寄件 → ③ 運送中 → ④ 已取件 / 已送達; null when cancelled, closed store or a parcel problem. */
  steps = computed(() => {
    const l = this.order().logistics, stage = this.stage();
    if (!l || !stage || ['cancelled', 'problem', 'store_closed'].includes(stage)) return null;
    const at = ({ unpaid: 0, book: 0, dropoff: 1, transit: 2, arrived: 2, done: 4 } as Record<string, number>)[stage] ?? 0;
    const labels = ['建立物流單', l.storePickup ? '超商寄件' : '物流收件', stage === 'arrived' ? '已到店' : '運送中', l.storePickup ? '已取件' : '已送達'];
    return labels.map((label, i) => ({ label, done: i < at, current: i === at }));
  });
  /** What the admin does now, in one sentence. */
  nextStep = computed(() => {
    const l = this.order().logistics;
    if (!l) return '';
    const where = l.service === 'UNIMARTC2C' ? ' 7-ELEVEN ' : l.service === 'FAMIC2C' ? '全家' : l.service === 'HILIFEC2C' ? '萊爾富' : '';
    switch (this.stage()) {
      case 'unpaid': return '確認收款後即可建立物流單。';
      case 'book': return '確認收件資料' + (l.service === 'POST' ? '、填寫包裹重量' : l.service === 'TCAT' ? '、選擇包裹尺寸' : '') + '後，按「建立綠界物流單」。';
      case 'dropoff': return l.storePickup
        ? `列印託運單（或出示${this.numberLabel()}），將包裹拿至${where}寄件。寄件後系統自動確認出貨並通知會員，不需要手動操作。`
        : `列印託運單貼在包裹上，交給${l.carrier}收件。收件後系統自動確認出貨並通知會員，不需要手動操作。`;
      case 'transit': return '包裹運送中，貨態會由綠界自動更新。';
      case 'arrived': return '包裹已到店，等待會員取件。';
      case 'done': return l.storePickup ? '會員已取件，出貨流程完成。' : '包裹已送達，出貨流程完成。';
      case 'problem': return l.canBook ? '物流異常，請確認狀況；需要重寄時可修改資料後重新建立物流單。' : '物流異常，請到綠界廠商後台確認狀況。';
      default: return '';
    }
  });
  constructor() {
    effect(() => {
      const l = this.order().logistics;
      if (!l) return;
      this.form = { ...this.form, receiverName: l.receiverName ?? '', receiverPhone: l.receiverPhone ?? '', storeId: l.store?.id ?? '',
        storeName: l.store?.name ?? '', storeAddress: l.store?.address ?? '', zip: l.zip ?? '', address: l.address ?? '' };
      this.editOpen.set(false);
    });
  }
  toggleEdit(e: Event) { e.preventDefault(); this.editOpen.update((v) => !v); }
  /** Only what the admin changed is sent; ECPay's other fields come from the order. */
  private changes(): Record<string, string | number> {
    const l = this.order().logistics!, f = this.form, out: Record<string, string | number> = {};
    const put = (key: string, value: string, before: string | null | undefined) => { if (value.trim() !== (before ?? '')) out[key] = value.trim(); };
    put('receiverName', f.receiverName, l.receiverName); put('receiverPhone', f.receiverPhone, l.receiverPhone);
    if (l.storePickup) { put('storeId', f.storeId, l.store?.id); put('storeName', f.storeName, l.store?.name); put('storeAddress', f.storeAddress, l.store?.address); }
    else { put('zip', f.zip, l.zip); put('address', f.address, l.address); }
    if (l.service === 'POST' && f.weightKg !== null) out['weightKg'] = Number(f.weightKg);
    if (l.service === 'TCAT') out['specification'] = f.specification;
    return out;
  }
  async book() {
    const o = this.order(), l = o.logistics;
    if (!l || this.busy()) return;
    if (l.service === 'POST' && !(Number(this.form.weightKg) > 0 && Number(this.form.weightKg) <= 20)) { this.message.set('中華郵政須填寫包裹重量（0～20 公斤）。'); return; }
    const ok = await dialogs.confirm(
      `將向綠界建立 ${l.carrier} 物流單（訂單 ${orderRef(o)}）。${l.booked ? '原物流單不再使用，請改用新的託運單號寄件。' : ''}`,
      { title: l.booked ? '重新建立物流單' : '建立綠界物流單', okText: '建立' },
    );
    if (!ok) return;
    this.busy.set('book'); this.message.set('');
    try {
      const r = await firstValueFrom(this.api.bookLogistics(o.id, { expectedVersion: l.version ?? '', ...this.changes() }));
      this.message.set(`已建立物流單，託運單號 ${r.trackingNumber}。`);
      this.changed.emit();
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '建立物流單失敗，請稍後再試。');
      this.changed.emit();
    } finally { this.busy.set(''); }
  }
  /** Opens the label: a window first (so the browser allows it), then the signed form is posted into it. */
  async print() {
    const o = this.order();
    if (this.busy()) return;
    const name = `ecpay-label-${o.id}`;
    const win = window.open('', name);
    this.busy.set('print'); this.message.set('');
    try {
      const f = await firstValueFrom(this.api.logisticsLabel(o.id));
      const form = document.createElement('form');
      form.method = 'POST'; form.action = f.action; form.target = name; form.style.display = 'none';
      for (const [k, v] of Object.entries(f.fields)) { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; form.appendChild(i); }
      document.body.appendChild(form); form.submit(); form.remove();
      if (!win) this.message.set('瀏覽器擋住了新視窗，請允許此網站開啟彈出視窗後再試。');
    } catch (e) {
      win?.close();
      this.message.set((e as HttpErrorResponse).error?.message || '無法開啟託運單，請稍後再試。');
    } finally { this.busy.set(''); }
  }
  /** The pickup store closed and the member picked another: ask ECPay to move the parcel, or record a back-office change. */
  async changeStore(manual: boolean) {
    const o = this.order(), l = o.logistics, store = l?.requestedStore;
    if (!l || !store || this.busy()) return;
    const ok = await dialogs.confirm(
      manual ? `確認已在綠界後台把訂單 ${orderRef(o)} 的取件門市改為「${store.name}」？` : `將請綠界把訂單 ${orderRef(o)} 的包裹改送到「${store.name}」。`,
      { title: '更換取件門市', okText: manual ? '已更新' : '送出' },
    );
    if (!ok) return;
    this.busy.set('store'); this.message.set('');
    try {
      const r = await firstValueFrom(this.api.changeLogisticsStore(o.id, { expectedVersion: l.version ?? '', ...(manual ? { manual: true } : {}) }));
      this.message.set(`取件門市已改為 ${r.logistics.store?.name ?? store.name}。`);
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '更換門市失敗，請稍後再試。');
    } finally { this.busy.set(''); this.changed.emit(); }
  }
  async refresh() {
    const o = this.order();
    if (this.busy()) return;
    this.busy.set('refresh'); this.message.set('');
    try {
      const r = await firstValueFrom(this.api.refreshLogistics(o.id));
      this.message.set(r.status ? '已向綠界查詢，貨態已更新。' : '已向綠界查詢，目前沒有新的貨態。');
      this.changed.emit();
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '查詢失敗，請稍後再試。');
    } finally { this.busy.set(''); }
  }
}
