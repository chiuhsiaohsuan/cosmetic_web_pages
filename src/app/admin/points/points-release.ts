import { Component, DestroyRef, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { PointsService } from '../../services/points';
import { AdminMemberService } from '../../services/admin-member';
import { environment } from '../../../enviroments/enviroment';

interface Audit {
  ok: boolean;
  ledger: { pending: number; available: number; debt: number };
  issues: Array<{ code: string }>;
  expiredBacklog: number;
}
const ISSUES: Record<string, string> = {
  ACCOUNT_LEDGER_MISMATCH: '帳戶餘額與點數紀錄不一致',
  LOTS_LEDGER_MISMATCH: '點數批次與紀錄不一致',
  TXN_ALLOCATION_MISMATCH: '扣點紀錄與分配不一致',
  LOT_OVER_ALLOCATED: '點數批次被扣超過額度',
  NEGATIVE_LEDGER_BALANCE: '點數紀錄出現負數',
  LOT_EXPIRY_INVALID: '點數到期日異常',
  VOID_LOT_HAS_BALANCE: '已作廢的點數仍有餘額',
};

/**
 * Points (release): the fixed earn policy in plain words, and a member points lookup.
 * Promotions (滿額加贈、點數加倍、免運、折扣) come after launch; the earn policy is fixed.
 */
@Component({
  selector: 'app-admin-points-release',
  imports: [FormsModule, RouterLink, DecimalPipe],
  styleUrl: './points-release.css',
  template: `
<section class="admin-workspace points-release">
  <header class="page-header">
    <div><h1>點數管理</h1></div>
    <a class="admin-secondary-link admin-action-link" routerLink="/admin/points-mall">點數商城商品</a>
  </header>

  <section class="admin-list-card">
    <header class="admin-list-header"><h2>會員點數查詢</h2></header>
    <div class="card-body">
      <form class="lookup" (ngSubmit)="lookup()">
        <label>會員編號或 Email<input name="who" [(ngModel)]="who" placeholder="例如：CY260001 或 member@example.com" maxlength="200" /></label>
        <button type="submit" [disabled]="busy()">{{ busy() ? '查詢中…' : '查詢' }}</button>
      </form>
      @if (error()) { <p class="admin-notice error" role="alert">{{ error() }}</p> }
      @if (result(); as r) {
        <div class="result">
          <div class="result-head">
            <h3>{{ label() }}</h3>
            @if (r.ok) { <span class="state ok" role="status">紀錄核對一致</span> }
            @else { <span class="state bad" role="alert">紀錄核對異常</span> }
            <button type="button" class="icon close-result" aria-label="關閉查詢結果" title="關閉" (click)="closeResult()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <dl class="metrics">
            <div class="main"><dt>可用點數</dt><dd>{{ r.ledger.available | number }}</dd></div>
            <div><dt>待生效</dt><dd>{{ r.ledger.pending | number }}</dd></div>
            <div><dt>待補扣</dt><dd>{{ r.ledger.debt | number }}</dd></div>
            <div><dt>已到期待處理</dt><dd>{{ r.expiredBacklog | number }}</dd></div>
          </dl>
          @if (!r.ok) {
            <div class="issues">
              <p>請勿自行調整，交由系統管理員處理：</p>
              <ul>@for (issue of r.issues; track $index) { <li>{{ issueName(issue.code) }}</li> }</ul>
            </div>
          }
          <p class="hint">待生效：訂單完成後第 8 天才可使用。待補扣：退款時點數已被使用、尚未扣回的部分，之後獲得的點數會先抵扣。</p>
        </div>
      }
    </div>
  </section>

  <section class="admin-list-card">
    <header class="admin-list-header"><h2>點數回饋規則</h2><span>固定規則，所有訂單一致適用</span></header>
    <dl class="policy">
      <div><dt>回饋比例</dt><dd>商品實付金額每 NT$1 累積 1 點（不含運費）</dd></div>
      <div><dt>發放時機</dt><dd>訂單完成後發放，先列為「待生效」</dd></div>
      <div><dt>生效時間</dt><dd>訂單完成後第 8 天生效（保留退貨期）</dd></div>
      <div><dt>有效期限</dt><dd>生效後 12 個月</dd></div>
      <div><dt>退款</dt><dd>部分或全額退款時，依退款金額收回對應點數</dd></div>
      <div><dt>點數用途</dt><dd>兌換點數商城商品；可與一般商品合併結帳、一起寄送</dd></div>
    </dl>
  </section>
</section>`,
})
export class AdminPointsRelease {
  private readonly http = inject(HttpClient);
  private readonly points = inject(PointsService);
  private readonly members = inject(AdminMemberService);
  private readonly base = environment.apiUrl + '/admin/points';
  readonly busy = signal(false);
  readonly error = signal('');
  readonly result = signal<Audit | null>(null);
  readonly label = signal('');
  who = '';

  constructor() {
    this.points.watchIdentity(() => { this.result.set(null); this.error.set('登入身分已變更，請重新整理頁面。'); }, inject(DestroyRef));
  }
  issueName(code: string) { return ISSUES[code] ?? '其他異常'; }
  /** Clears the lookup so the panel is back to just the search box. */
  closeResult() { this.result.set(null); this.label.set(''); this.error.set(''); this.who = ''; }

  async lookup() {
    const who = this.who.trim();
    if (!who || this.busy()) return;
    this.busy.set(true); this.error.set(''); this.result.set(null);
    try {
      let id = who, name = '會員 #' + who;
      if (!/^[1-9]\d{0,9}$/.test(who)) {
        // 會員編號 (CY260001, any case) or Email.
        const users = await firstValueFrom(this.members.getUsers());
        const key = who.toLowerCase();
        const user = (users ?? []).find((u: { email?: string; memberNo?: string | null }) => (u.email ?? '').toLowerCase() === key || (u.memberNo ?? '').toLowerCase() === key);
        if (!user) { this.error.set('找不到這個會員編號或 Email 的會員。'); return; }
        id = String(user.id); name = `${user.name || user.email}（${user.memberNo ? '會員編號 ' + user.memberNo : '會員 #' + user.id}）`;
      }
      this.result.set(await firstValueFrom(this.points.scoped(this.http.get<Audit>(`${this.base}/members/${id}/reconciliation`, { withCredentials: true }))));
      this.label.set(name);
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.error.set(status === 404 ? '找不到這位會員。' : status === 401 || status === 403 ? '登入逾時或沒有管理權限，請重新登入。' : '點數資料暫時無法讀取，請稍後再試。');
    } finally { this.busy.set(false); }
  }
}
