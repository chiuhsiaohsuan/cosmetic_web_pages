import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { fadingNotice } from '../admin-notice';
import { dialogs } from '../../shared/dialog';
import {
  ENTRY_LABEL, StoredValueAccountDetail, StoredValueAccountRow, StoredValueApi, StoredValueEntry, StoredValuePlan, TOPUP_METHOD_LABEL,
} from '../../services/stored-value';

interface PlanForm { id: string | null; name: string; payAmount: string; bonusAmount: string; sortOrder: string; active: boolean; version: string; startDate: string; endDate: string }
const emptyPlan = (): PlanForm => ({ id: null, name: '', payAmount: '', bonusAmount: '0', sortOrder: '0', active: true, version: '', startDate: '', endDate: '' });
const whole = (v: string) => (/^\d+$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : NaN);

/**
 * 後台 › 儲值金 (schema 091): the 儲值方案 members top up by, every member's balance, and for one member the history,
 * 門市儲值 (money paid in the shop, credited at once) and 退還儲值金 (the 本金 left is refunded by hand; 贈送金 is forfeited).
 */
@Component({
  selector: 'app-admin-stored-value',
  imports: [FormsModule, DatePipe, DecimalPipe],
  styleUrl: './admin-stored-value.css',
  template: `<section class="sv-admin">
    <header class="page-header"><div><h1>儲值金</h1></div></header>
    @if (error()) { <p class="notice error" role="alert">{{ error() }} <button type="button" (click)="load()" class="refresh-btn" aria-label="重新載入" title="重新載入">↻</button></p> }
    @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }
    @if (available() === false) {
      <p class="notice error" role="alert">資料庫尚未套用 091，儲值金功能尚未開放。</p>
    } @else if (available()) {
      <section class="admin-list-card">
        <header class="admin-list-header"><h2>儲值方案</h2><span>會員在「我的儲值金」選擇方案線上儲值；門市儲值也可以直接套用方案</span></header>
        <div class="admin-table-scroll" tabindex="0">
          <table class="sv-table">
            <thead><tr><th>方案名稱</th><th>儲值金額</th><th>加贈</th><th>可用金額</th><th>上架期間</th><th>排序</th><th>狀態</th><th>操作</th></tr></thead>
            <tbody>
              @for (p of plans(); track p.id) {
                <tr [class.inactive]="!p.active || p.period === 'ended'">
                  <td>{{ p.name }}</td><td>NT$ {{ p.payAmount | number: '1.0-0' }}</td><td>NT$ {{ p.bonusAmount | number: '1.0-0' }}</td>
                  <td>NT$ {{ p.payAmount + p.bonusAmount | number: '1.0-0' }}</td><td class="period">{{ periodText(p) }}</td><td>{{ p.sortOrder }}</td><td>{{ statusText(p) }}</td>
                  <td class="actions"><button type="button" (click)="editPlan(p)">編輯</button>
                    <button type="button" (click)="togglePlan(p)" [disabled]="saving()">{{ p.active ? '停用' : '啟用' }}</button></td>
                </tr>
              } @empty { <tr><td colspan="8" class="muted">尚未建立儲值方案。</td></tr> }
            </tbody>
          </table>
        </div>
        <form class="sv-plan-form" (ngSubmit)="savePlan()">
          <h3>{{ planForm.id ? '編輯方案' : '新增方案' }}</h3>
          <label>方案名稱<input name="pName" [(ngModel)]="planForm.name" maxlength="60" placeholder="例如：儲值 10,000 送 1,000" required /></label>
          <label>儲值金額（NT$）<input name="pPay" [(ngModel)]="planForm.payAmount" inputmode="numeric" placeholder="100～200,000" required /></label>
          <label>加贈金額（NT$）<input name="pBonus" [(ngModel)]="planForm.bonusAmount" inputmode="numeric" placeholder="0" /></label>
          <label>開始日期<input type="date" name="pStart" [(ngModel)]="planForm.startDate" /></label>
          <label>結束日期<input type="date" name="pEnd" [(ngModel)]="planForm.endDate" [min]="planForm.startDate" /></label>
          <p class="hint">上架期間可不填（不限期間）。期間外的方案不會顯示給會員，門市儲值仍可選用。</p>
          <label>排序<input name="pSort" [(ngModel)]="planForm.sortOrder" inputmode="numeric" placeholder="0" /></label>
          <label class="check"><input type="checkbox" name="pActive" [(ngModel)]="planForm.active" /> 開放儲值</label>
          <div class="form-actions">
            <button type="submit" class="primary" [disabled]="saving()">{{ saving() ? '儲存中…' : planForm.id ? '儲存方案' : '新增方案' }}</button>
            @if (planForm.id) { <button type="button" (click)="planForm = blank()">取消編輯</button> }
          </div>
        </form>
      </section>

      <section class="admin-list-card">
        <header class="admin-list-header"><h2>會員儲值金</h2>
          @if (totals(); as t) { <span>{{ t.members }} 位會員有餘額・本金合計 NT$ {{ t.principal | number: '1.0-0' }}・贈送金合計 NT$ {{ t.bonus | number: '1.0-0' }}</span> }</header>
        <form class="sv-search" (ngSubmit)="search()">
          <input name="q" [(ngModel)]="q" maxlength="60" placeholder="會員編號、姓名、Email 或手機" aria-label="搜尋會員" />
          <button type="submit">搜尋</button>
          @if (searched()) { <button type="button" (click)="q = ''; search()">清除</button> }
        </form>
        <div class="admin-table-scroll" tabindex="0">
          <table class="sv-table">
            <thead><tr><th>會員編號</th><th>姓名</th><th>本金</th><th>贈送金</th><th>可用餘額</th><th>最後異動</th><th>操作</th></tr></thead>
            <tbody>
              @for (a of accounts(); track a.userId) {
                <tr [class.selected]="detail()?.userId === a.userId">
                  <td>{{ a.memberNo || '—' }}</td><td>{{ a.name || '—' }}</td><td>NT$ {{ a.principal | number: '1.0-0' }}</td><td>NT$ {{ a.bonus | number: '1.0-0' }}</td>
                  <td><strong>NT$ {{ a.total | number: '1.0-0' }}</strong></td><td>{{ a.updatedAt ? (a.updatedAt | date: 'yyyy/MM/dd HH:mm' : '+0800') : '—' }}</td>
                  <td class="actions"><button type="button" (click)="open(a.userId)">查看 / 儲值</button></td>
                </tr>
              } @empty { <tr><td colspan="7" class="muted">{{ searched() ? '找不到符合的會員。' : '目前沒有會員有儲值金餘額；可用上方搜尋找到會員後進行門市儲值。' }}</td></tr> }
            </tbody>
          </table>
        </div>
      </section>

      @if (detail(); as d) {
        <section class="admin-list-card sv-detail" aria-label="會員儲值金明細">
          <header class="admin-list-header"><h2>{{ d.name || '會員' }}（{{ d.memberNo || '#' + d.userId }}）</h2>
            <span>可用餘額 NT$ {{ d.total | number: '1.0-0' }}・本金 NT$ {{ d.principal | number: '1.0-0' }}・贈送金 NT$ {{ d.bonus | number: '1.0-0' }}</span>
            <button type="button" class="close" (click)="detail.set(null)" aria-label="關閉">×</button></header>
          <div class="sv-detail-forms">
            <form class="sv-box" (ngSubmit)="shopTopup(d)">
              <h3>門市儲值</h3>
              <p class="muted">會員在門市以現金或轉帳儲值後登錄，儲值金立即入帳。</p>
              <label>儲值方案<select name="tPlan" [(ngModel)]="topupPlan">
                <option value="">自訂金額</option>
                @for (p of plans(); track p.id) { <option [value]="p.id">{{ p.name }}（儲值 {{ p.payAmount | number: '1.0-0' }}＋加贈 {{ p.bonusAmount | number: '1.0-0' }}）{{ p.active ? '' : '・已停用' }}</option> }
              </select></label>
              @if (!topupPlan) {
                <label>儲值金額（NT$）<input name="tPay" [(ngModel)]="topupPay" inputmode="numeric" required /></label>
                <label>加贈金額（NT$）<input name="tBonus" [(ngModel)]="topupBonus" inputmode="numeric" placeholder="0" /></label>
              }
              <label>備註<input name="tNote" [(ngModel)]="topupNote" maxlength="100" placeholder="例如：現金、轉帳末五碼" /></label>
              <div class="form-actions"><button type="submit" class="primary" [disabled]="saving()">確認入帳</button></div>
            </form>
            <form class="sv-box" (ngSubmit)="withdraw(d)">
              <h3>退還儲值金</h3>
              <p class="muted">退還剩餘本金 NT$ {{ d.principal | number: '1.0-0' }}（請另以轉帳或現金退給會員），贈送金 NT$ {{ d.bonus | number: '1.0-0' }} 作廢，餘額歸零。</p>
              <label>退款方式<input name="wNote" [(ngModel)]="withdrawNote" maxlength="100" placeholder="例如：已轉帳退還（末五碼 12345）" /></label>
              <div class="form-actions"><button type="submit" class="danger" [disabled]="saving() || !d.total">退還並歸零</button></div>
            </form>
          </div>
          <h3 class="sv-history-title">儲值紀錄</h3>
          <div class="admin-table-scroll" tabindex="0">
            <table class="sv-table">
              <thead><tr><th>時間</th><th>項目</th><th>本金</th><th>贈送金</th><th>餘額</th><th>說明</th></tr></thead>
              <tbody>
                @for (e of d.entries; track e.id) {
                  <tr><td>{{ e.createdAt | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</td><td>{{ label(e) }}</td>
                    <td [class.minus]="e.principal < 0">{{ signed(e.principal) }}</td><td [class.minus]="e.bonus < 0">{{ signed(e.bonus) }}</td>
                    <td>NT$ {{ e.balance | number: '1.0-0' }}</td><td>{{ e.orderNo ? '訂單 ' + e.orderNo : '' }}{{ e.orderNo && e.note ? '・' : '' }}{{ e.note || '' }}</td></tr>
                } @empty { <tr><td colspan="6" class="muted">尚無紀錄。</td></tr> }
              </tbody>
            </table>
          </div>
          @if (d.topups.length) {
            <h3 class="sv-history-title">儲值付款</h3>
            <div class="admin-table-scroll" tabindex="0">
              <table class="sv-table">
                <thead><tr><th>建立時間</th><th>方案</th><th>付款方式</th><th>儲值</th><th>加贈</th><th>狀態</th></tr></thead>
                <tbody>
                  @for (t of d.topups; track t.id) {
                    <tr><td>{{ t.createdAt | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</td><td>{{ t.planName || '自訂金額' }}</td><td>{{ methodLabel[t.method] }}</td>
                      <td>NT$ {{ t.payAmount | number: '1.0-0' }}</td><td>NT$ {{ t.bonusAmount | number: '1.0-0' }}</td>
                      <td>{{ t.status === 'paid' ? '已入帳' : t.expired ? '已逾期未繳' : '待繳費' }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>
      }
      <ul class="rules">
        <li>儲值金只能支付療程費用；不足的部分由會員以其他方式付款。每次扣款先扣本金，本金用完再扣贈送金；退還儲值金時退還剩餘本金（已儲值本金扣除已使用金額），贈送金不退。</li>
        <li>未付款訂單取消時，儲值金自動退回；已付款療程退款時，以儲值金支付的比例退回儲值金，其餘照常退款（信用卡刷退會自動扣除退回儲值金的部分）。</li>
        <li>儲值不計點數與會員等級；會員用儲值金購買療程時，照常累積點數與等級消費。</li>
      </ul>
    }
  </section>`,
})
export class AdminStoredValue {
  private api = inject(StoredValueApi);
  private route = inject(ActivatedRoute, { optional: true });
  readonly available = signal<boolean | null>(null);
  readonly plans = signal<StoredValuePlan[]>([]);
  readonly accounts = signal<StoredValueAccountRow[]>([]);
  readonly totals = signal<{ principal: number; bonus: number; members: number } | null>(null);
  readonly detail = signal<StoredValueAccountDetail | null>(null);
  readonly saving = signal(false);
  readonly searched = signal(false);
  readonly error = signal('');
  readonly message = fadingNotice();
  readonly methodLabel = TOPUP_METHOD_LABEL;
  planForm: PlanForm = emptyPlan();
  q = '';
  topupPlan = ''; topupPay = ''; topupBonus = ''; topupNote = '';
  withdrawNote = '';
  constructor() { void this.load(); }
  blank() { return emptyPlan(); }
  private fail(e: unknown, fallback: string) { this.error.set((e as HttpErrorResponse)?.error?.message || fallback); }
  async load() {
    this.error.set('');
    try {
      const p = await this.api.plans();
      this.available.set(p.available); this.plans.set(p.items);
      if (p.available) await this.search(false);
      // 會員管理 › 查看 › 查看儲值金明細 opens that member here.
      const member = this.route?.snapshot.queryParamMap.get('member');
      if (p.available && member && /^\d+$/.test(member)) await this.open(member);
    } catch (e) { this.fail(e, '儲值金資料載入失敗'); }
  }
  async search(mark = true) {
    try {
      const r = await this.api.accounts(this.q.trim());
      this.accounts.set(r.items); this.totals.set(r.totals ?? null); this.searched.set(mark && !!this.q.trim());
    } catch (e) { this.fail(e, '會員儲值金載入失敗'); }
  }
  editPlan(p: StoredValuePlan) {
    this.planForm = { id: p.id, name: p.name, payAmount: String(p.payAmount), bonusAmount: String(p.bonusAmount), sortOrder: String(p.sortOrder), active: p.active, version: p.version,
      startDate: p.startDate || '', endDate: p.endDate || '' };
  }
  /** 上架期間 as 2027/01/01 – 2027/01/31, 2027/01/01 起, 至 2027/01/31, or 不限. */
  periodText(p: StoredValuePlan) {
    const d = (v: string) => v.replace(/-/g, '/');
    if (p.startDate && p.endDate) return d(p.startDate) + ' – ' + d(p.endDate);
    if (p.startDate) return d(p.startDate) + ' 起';
    if (p.endDate) return '至 ' + d(p.endDate);
    return '不限';
  }
  statusText(p: StoredValuePlan) {
    if (!p.active) return '已停用';
    return p.period === 'upcoming' ? '未開始' : p.period === 'ended' ? '已結束' : '開放中';
  }
  async savePlan() {
    const f = this.planForm, pay = whole(f.payAmount), bonus = whole(f.bonusAmount || '0'), sort = whole(f.sortOrder || '0');
    if (!f.name.trim()) { this.error.set('請填寫方案名稱'); return; }
    if (!(pay >= 100 && pay <= 200000)) { this.error.set('儲值金額須為 100 至 200,000 的整數'); return; }
    if (!(bonus >= 0 && bonus <= pay)) { this.error.set('加贈金額須為整數，且不可超過儲值金額'); return; }
    if (f.startDate && f.endDate && f.startDate > f.endDate) { this.error.set('結束日期不可早於開始日期'); return; }
    await this.writePlan({ ...(f.id ? { id: f.id, expectedVersion: f.version } : {}), name: f.name.trim(), payAmount: pay, bonusAmount: bonus, sortOrder: Number.isFinite(sort) ? sort : 0, active: f.active,
      startDate: f.startDate || null, endDate: f.endDate || null },
      f.id ? '已儲存方案' : '已新增方案');
  }
  async togglePlan(p: StoredValuePlan) {
    await this.writePlan({ id: p.id, expectedVersion: p.version, name: p.name, payAmount: p.payAmount, bonusAmount: p.bonusAmount, sortOrder: p.sortOrder, active: !p.active,
      startDate: p.startDate ?? null, endDate: p.endDate ?? null },
      p.active ? '已停用方案' : '已啟用方案');
  }
  private async writePlan(body: Parameters<StoredValueApi['savePlan']>[0], done: string) {
    if (this.saving()) return;
    this.saving.set(true); this.error.set('');
    try { await this.api.savePlan(body); this.planForm = emptyPlan(); this.plans.set((await this.api.plans()).items); this.message.set(done); }
    catch (e) { this.fail(e, '儲存失敗，請稍後再試'); }
    finally { this.saving.set(false); }
  }
  async open(userId: string) {
    this.error.set(''); this.topupPlan = ''; this.topupPay = ''; this.topupBonus = ''; this.topupNote = ''; this.withdrawNote = '';
    try { this.detail.set(await this.api.account(userId)); }
    catch (e) { this.fail(e, '會員儲值金載入失敗'); }
  }
  async shopTopup(d: StoredValueAccountDetail) {
    if (this.saving()) return;
    let body: { planId?: number; payAmount?: number; bonusAmount?: number; note?: string }, text: string;
    if (this.topupPlan) {
      const p = this.plans().find((x) => x.id === this.topupPlan);
      if (!p) return;
      body = { planId: Number(p.id) }; text = `「${p.name}」：入帳本金 NT$ ${p.payAmount.toLocaleString('en-US')}、贈送金 NT$ ${p.bonusAmount.toLocaleString('en-US')}`;
    } else {
      const pay = whole(this.topupPay), bonus = whole(this.topupBonus || '0');
      if (!(pay >= 1 && pay <= 200000)) { this.error.set('儲值金額須為 1 至 200,000 的整數'); return; }
      if (!(bonus >= 0 && bonus <= pay)) { this.error.set('加贈金額須為整數，且不可超過儲值金額'); return; }
      body = { payAmount: pay, bonusAmount: bonus }; text = `入帳本金 NT$ ${pay.toLocaleString('en-US')}、贈送金 NT$ ${bonus.toLocaleString('en-US')}`;
    }
    if (this.topupNote.trim()) body.note = this.topupNote.trim();
    if (!(await dialogs.confirm(`確定為 ${d.name || '這位會員'}登錄門市儲值？\n${text}`, { okText: '確認入帳' }))) return;
    this.saving.set(true); this.error.set('');
    try { await this.api.shopTopup(d.userId, body); this.message.set('已入帳'); await this.open(d.userId); await this.search(this.searched()); }
    catch (e) { this.fail(e, '入帳失敗，請重新整理後確認是否已入帳，再決定是否重試'); }
    finally { this.saving.set(false); }
  }
  async withdraw(d: StoredValueAccountDetail) {
    if (this.saving()) return;
    if (!this.withdrawNote.trim()) { this.error.set('請填寫退款方式，例如「已轉帳退還」'); return; }
    if (!(await dialogs.confirm(`確定退還 ${d.name || '這位會員'}的儲值金？\n退還本金 NT$ ${d.principal.toLocaleString('en-US')}，贈送金 NT$ ${d.bonus.toLocaleString('en-US')} 作廢，餘額歸零。`, { okText: '退還並歸零', danger: true }))) return;
    this.saving.set(true); this.error.set('');
    try { await this.api.withdraw(d.userId, { note: this.withdrawNote.trim(), expectedPrincipal: d.principal, expectedBonus: d.bonus }); this.message.set('已退還並歸零'); await this.open(d.userId); await this.search(this.searched()); }
    catch (e) { this.fail(e, '退還失敗，請重新整理後確認結果'); }
    finally { this.saving.set(false); }
  }
  label(e: StoredValueEntry) { return ENTRY_LABEL[e.kind] ?? e.kind; }
  signed(n: number) { return n === 0 ? '—' : (n > 0 ? '＋' : '−') + 'NT$ ' + Math.abs(n).toLocaleString('en-US'); }
}
