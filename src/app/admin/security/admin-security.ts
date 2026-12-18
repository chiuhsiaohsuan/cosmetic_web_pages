import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';
import { LoginHistory } from '../../shared/login-history';

type Status = { available: boolean; enabled: boolean; recoveryLeft: number };

/**
 * 後台 › 帳號安全 (schema 075): 兩步驟驗證 for the signed-in admin. Set-up shows the key (typed into Google
 * Authenticator, Microsoft Authenticator, 1Password …) and asks for one code to confirm; the 備用碼 are shown once.
 * Turning it off or getting new 備用碼 needs a current code. Lost phone and 備用碼: the DBA removes the row (see
 * backend/schema/cosmetic_v2/production-precheck.md).
 */
@Component({
  selector: 'app-admin-security',
  imports: [FormsModule, LoginHistory],
  template: `
    <section class="reviews-admin security">
      <header class="page-header"><div>
        <h1>帳號安全</h1>
        <p class="lead">開啟兩步驟驗證後，登入後台除了密碼，還要輸入手機驗證器 App 上的 6 位數驗證碼。</p>
      </div></header>
      @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
      @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }
      @if (!status()) { <p role="status">正在載入…</p> }
      @else if (!status()!.available) { <p class="phase-note" role="note">資料庫尚未套用 075，兩步驟驗證暫時無法設定。</p> }
      @else {
        <section class="admin-list-card panel">
          <h2>兩步驟驗證 <span class="state" [class.on]="status()!.enabled">{{ status()!.enabled ? '已開啟' : '未開啟' }}</span></h2>
          @if (codes().length) {
            <div class="codes" role="region" aria-label="備用碼">
              <p><strong>請把這 8 組備用碼抄下或存到安全的地方。</strong>手機不在身邊時，每組可代替驗證碼登入一次；離開此頁後不會再顯示。</p>
              <ol>@for (c of codes(); track c) { <li><code>{{ c }}</code></li> }</ol>
              <div class="action-center"><button type="button" (click)="copy()">複製備用碼</button>
                <button type="button" class="secondary" (click)="codes.set([])">我已保存</button></div>
            </div>
          } @else if (status()!.enabled) {
            <p>剩餘備用碼：{{ status()!.recoveryLeft }} 組{{ status()!.recoveryLeft <= 2 ? '，建議重新產生' : '' }}。</p>
            <form class="row" (ngSubmit)="act('recovery')">
              <label>目前的驗證碼<input name="code" [(ngModel)]="code" maxlength="12" autocomplete="one-time-code" placeholder="6 位數驗證碼或備用碼" /></label>
              <button type="submit" [disabled]="busy()">重新產生備用碼</button>
              <button type="button" class="danger" [disabled]="busy()" (click)="act('disable')">關閉兩步驟驗證</button>
            </form>
          } @else if (setup()) {
            <ol class="steps">
              <li>在手機安裝驗證器 App（例如 Google Authenticator、Microsoft Authenticator）。</li>
              <li>在 App 選「輸入設定金鑰」，帳戶名稱可填「承檍後台」，金鑰如下（類型選「依時間」）：
                <p class="key"><code>{{ setup()!.secret }}</code> <button type="button" class="secondary" (click)="copyKey()">複製金鑰</button></p>
                <details><summary>使用密碼管理工具？</summary><p class="uri"><code>{{ setup()!.uri }}</code></p></details></li>
              <li>輸入 App 顯示的 6 位數驗證碼完成開啟：</li>
            </ol>
            <form class="row" (ngSubmit)="act('enable')">
              <label>驗證碼<input name="code" [(ngModel)]="code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位數" /></label>
              <button type="submit" [disabled]="busy()">確認開啟</button>
              <button type="button" class="secondary" [disabled]="busy()" (click)="setup.set(null)">取消</button>
            </form>
          } @else {
            <p>密碼外洩時，沒有手機上的驗證碼也無法登入後台。</p>
            <div class="action-center"><button type="button" [disabled]="busy()" (click)="start()">開始設定</button></div>
          }
        </section>
      }
      <section class="admin-list-card panel"><app-login-history [admin]="true" /></section>
    </section>
  `,
  styleUrl: '../reviews/admin-reviews.css',
  styles: `
    .security .panel { padding: 20px 24px; text-align: left; margin-bottom: 16px; }
    .security .panel app-login-history ::ng-deep .login-history { margin-top: 0; }
    .security h2 { font-size: 18px; margin: 0 0 12px; display: flex; gap: 10px; align-items: center; }
    .security .state { font-size: 13px; padding: 2px 10px; border-radius: 999px; background: #eee; color: #555; }
    .security .state.on { background: #e3f3e6; color: #22653a; }
    .security .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
    .security .row label { display: flex; flex-direction: column; gap: 4px; }
    .security .row input { width: 200px; }
    .security .steps li { margin: 0 0 10px; line-height: 1.7; }
    .security .key { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    .security .key code { font-size: 18px; letter-spacing: 1px; }
    .security .uri code { word-break: break-all; font-size: 12px; }
    .security .codes ol { columns: 2; max-width: 360px; font-size: 16px; }
    .security button.danger { background: #b3261e; border-color: #b3261e; color: #fff; }
  `,
})
export class AdminSecurity {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/admin/security/totp`;
  status = signal<Status | null>(null);
  setup = signal<{ secret: string; uri: string } | null>(null);
  codes = signal<string[]>([]);
  busy = signal(false);
  error = signal('');
  message = signal('');
  code = '';
  constructor() { this.load(); }
  load() {
    this.http.get<Status>(this.base).subscribe({
      next: (s) => this.status.set(s),
      error: (e) => this.error.set(e?.error?.message || '帳號安全設定暫時無法載入'),
    });
  }
  start() {
    this.busy.set(true); this.error.set(''); this.message.set('');
    this.http.post<{ secret: string; uri: string }>(`${this.base}/setup`, {}).subscribe({
      next: (s) => { this.busy.set(false); this.code = ''; this.setup.set(s); },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '無法開始設定，請稍後再試'); },
    });
  }
  act(action: 'enable' | 'disable' | 'recovery') {
    const code = this.code.trim();
    if (!code) return this.error.set('請輸入驗證碼');
    this.busy.set(true); this.error.set(''); this.message.set('');
    this.http.post<{ recoveryCodes?: string[] }>(`${this.base}/${action}`, { code }).subscribe({
      next: (r) => {
        this.busy.set(false); this.code = ''; this.setup.set(null);
        this.codes.set(r.recoveryCodes ?? []);
        this.message.set({ enable: '兩步驟驗證已開啟。', disable: '兩步驟驗證已關閉。', recovery: '已產生新的備用碼，舊的備用碼已失效。' }[action]);
        this.load();
      },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '操作未完成，請稍後再試'); },
    });
  }
  copy() { void navigator.clipboard?.writeText(this.codes().join('\n')).then(() => this.message.set('已複製備用碼')); }
  copyKey() { void navigator.clipboard?.writeText(this.setup()!.secret.replace(/ /g, '')).then(() => this.message.set('已複製金鑰')); }
}
