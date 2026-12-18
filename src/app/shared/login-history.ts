import { Component, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

type Event = { at: string; outcome: 'ok' | 'bad_password' | 'bad_code' | 'disabled'; method: 'password' | 'line'; device: string; ip: string; newDevice: boolean; current: boolean };
const OUTCOME: Record<Event['outcome'], string> = { ok: '登入成功', bad_password: '密碼錯誤', bad_code: '驗證碼錯誤', disabled: '帳號停用中' };

/** 最近登入紀錄 (schema 075) of the signed-in account: member center 個人資料 and 後台 帳號安全. Hidden before 075. */
@Component({
  selector: 'app-login-history',
  imports: [DatePipe],
  template: `
    @if (available()) {
      <section class="login-history" aria-labelledby="login-history-title">
        <h3 id="login-history-title">最近登入紀錄</h3>
        <p class="hint">保留 {{ keepDays() }} 天。看到不是您本人的登入，請立即修改密碼{{ admin() ? '並開啟兩步驟驗證' : '' }}。</p>
        @if (!items().length) { <p>目前沒有紀錄。</p> }
        @else {
          <div class="scroll" tabindex="0"><table>
            <thead><tr><th>時間（台北）</th><th>結果</th><th>裝置</th><th>IP</th></tr></thead>
            <tbody>
              @for (e of items(); track $index) {
                <tr [class.bad]="e.outcome !== 'ok'">
                  <td>{{ e.at | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}</td>
                  <td>{{ label[e.outcome] }}{{ e.method === 'line' ? '（LINE）' : '' }}</td>
                  <td>{{ e.device }}@if (e.current) { <span class="tag">此裝置</span> } @else if (e.newDevice) { <span class="tag new">新裝置</span> }</td>
                  <td class="ip">{{ e.ip }}</td>
                </tr>
              }
            </tbody>
          </table></div>
        }
      </section>
    }
  `,
  styles: `
    .login-history { margin-top: 20px; text-align: left; }
    .login-history h3 { margin: 0 0 4px; }
    .login-history .hint { margin: 0 0 10px; font-size: 13px; color: #6b6b6b; }
    .login-history .scroll { overflow-x: auto; }
    .login-history table { width: 100%; border-collapse: collapse; font-size: 14px; }
    .login-history th, .login-history td { padding: 8px 10px; border-bottom: 1px solid #eee; text-align: center; white-space: nowrap; }
    .login-history th { font-weight: 600; color: #555; }
    .login-history tr.bad td { color: #b3261e; }
    .login-history .tag { margin-left: 6px; font-size: 12px; padding: 1px 8px; border-radius: 999px; background: #eef2f7; color: #3b4a5c; }
    .login-history .tag.new { background: #fff3e0; color: #8a4b00; }
    .login-history td.ip { font-family: ui-monospace, monospace; font-size: 13px; }
    @media (max-width: 600px) {
      .login-history thead { display: none; }
      .login-history tr { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; padding: 10px 0; border-bottom: 1px solid #eee; }
      .login-history td { padding: 0; border: 0; text-align: left; white-space: normal; }
      .login-history td:nth-child(2), .login-history td.ip { text-align: right; }
    }
  `,
})
export class LoginHistory {
  private http = inject(HttpClient);
  admin = input(false);
  readonly label = OUTCOME;
  available = signal(false);
  keepDays = signal(90);
  items = signal<Event[]>([]);
  constructor() {
    this.http.get<{ available: boolean; keepDays: number; items: Event[] }>(`${environment.apiUrl}/me/login-events`).subscribe({
      next: (r) => { this.available.set(r.available); this.keepDays.set(r.keepDays); this.items.set(r.items); },
      error: () => this.available.set(false),
    });
  }
}
