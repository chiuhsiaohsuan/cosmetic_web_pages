import { fadingNotice } from '../admin-notice';
import { Component, computed, inject, signal } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { DatePipe, DecimalPipe } from '@angular/common';
import { CommerceAdminApi, CommerceRefund, commerceMessage } from './commerce-admin-api';

const STATUS: Record<string, string> = { requested: '待審核', approved: '已退款', rejected: '已拒絕', processing: '處理中' };

/** Refund requests: approve after the money has actually been returned, or reject. */
@Component({
  selector: 'app-admin-refunds',
  imports: [FormsModule, DatePipe, DecimalPipe],
  templateUrl: './admin-refunds.html',
  styleUrl: './commerce-admin.css',
})
export class AdminRefunds {
  private readonly dialog = dialogs;
  private readonly api = inject(CommerceAdminApi);
  readonly refunds = signal<CommerceRefund[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly showDone = signal(false);
  readonly openId = signal<string | null>(null);
  reference = '';
  readonly pending = computed(() => this.refunds().filter((r) => r.status === 'requested'));
  readonly done = computed(() => this.refunds().filter((r) => r.status !== 'requested'));
  readonly rows = computed(() => this.showDone() ? this.done() : this.pending());
  statusLabel(r: CommerceRefund) { return STATUS[r.status] ?? r.status; }
  total(r: CommerceRefund) { return Number(r.goods_amount) + Number(r.shipping_amount); }

  async ngOnInit() { await this.load(); }
  /** keepMessages: reload after an action without hiding its error or notice. */
  async load(keepMessages = false) {
    this.loading.set(true); if (!keepMessages) this.error.set('');
    try { this.refunds.set(await this.api.refunds()); }
    catch (e) { this.error.set(commerceMessage(e, '退款資料讀取失敗，請重新整理頁面。')); }
    finally { this.loading.set(false); }
  }
  toggle(r: CommerceRefund) { this.openId.set(this.openId() === r.id ? null : r.id); this.reference = ''; this.error.set(''); }

  async approve(r: CommerceRefund) {
    if (!this.reference.trim()) { this.error.set('請填寫退款憑證或轉帳參考號碼，方便日後查帳。'); return; }
    await this.run(() => this.api.decideRefund(r.id, true, this.reference.trim()), `退款 #${r.id} 已登錄完成，相關點數已回收。`);
  }
  async reject(r: CommerceRefund) {
    if (!(await this.dialog.confirm(`確定拒絕訂單 #${r.order_id} 的退款申請？`, { okText: '拒絕退款', danger: true }))) return;
    await this.run(() => this.api.decideRefund(r.id, false, ''), `退款 #${r.id} 已拒絕。`);
  }
  private async run(action: () => Promise<unknown>, done: string) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try { await action(); this.notice.set(done); this.openId.set(null); }
    catch (e) { this.error.set(commerceMessage(e)); }
    finally { this.busy.set(false); await this.load(true); }
  }
}
