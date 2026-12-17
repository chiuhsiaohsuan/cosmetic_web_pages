import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { environment } from '../../enviroments/enviroment';
import { CartService } from '../services/cart';

const BASE = environment.apiUrl + '/v2/restock';

/** 到貨通知: a sold-out option lets a member ask to be told when it is back. Guests see a login link. */
@Component({
  selector: 'app-restock-notify',
  imports: [RouterLink],
  template: `
    <div class="restock">
      @if (!member()) {
        <a class="restock-login" routerLink="/login">登入後可登記到貨通知</a>
      } @else if (subscribed()) {
        <span class="restock-done">已登記到貨通知，補貨後會通知您</span>
        <button type="button" class="restock-cancel" (click)="cancel()" [disabled]="busy()">取消登記</button>
      } @else {
        <button type="button" class="restock-btn" (click)="subscribe()" [disabled]="busy()">{{ busy() ? '處理中…' : '到貨通知我' }}</button>
      }
      @if (error()) { <p class="restock-error" role="alert">{{ error() }}</p> }
    </div>
  `,
  styles: [`
    .restock { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; font-size: 13px; }
    .restock-btn, .restock-cancel { border: 1px solid #b9a89a; background: #fff; color: #4a3b31; border-radius: 999px; padding: 4px 14px; font-size: 13px; cursor: pointer; }
    .restock-btn:hover:not(:disabled), .restock-cancel:hover:not(:disabled) { background: #f6f1ec; }
    .restock-btn:disabled, .restock-cancel:disabled { opacity: .6; cursor: default; }
    .restock-done { color: #4d6a52; }
    .restock-login { color: #8a5a3c; }
    .restock-error { width: 100%; margin: 0; color: #8b3d35; }
  `],
})
export class RestockNotify {
  readonly skuId = input.required<string>();
  private http = inject(HttpClient);
  readonly member = inject(CartService).isMember;
  readonly mine = signal<string[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  private loaded = false;

  constructor() {
    effect(() => {
      if (!this.member() || this.loaded) return;
      this.loaded = true;
      untracked(() => this.http.get<{ skuIds: string[] }>(BASE, { withCredentials: true }).subscribe({
        next: (r) => this.mine.set((r?.skuIds || []).map(String)),
        error: () => { this.loaded = false; },
      }));
    });
    effect(() => { this.skuId(); untracked(() => this.error.set('')); });
  }

  subscribed() { return this.mine().includes(String(this.skuId())); }

  subscribe() { this.send('put'); }
  cancel() { this.send('delete'); }

  private send(method: 'put' | 'delete') {
    const id = String(this.skuId());
    this.busy.set(true); this.error.set('');
    const url = `${BASE}/${encodeURIComponent(id)}`;
    const req = method === 'put' ? this.http.put(url, {}, { withCredentials: true }) : this.http.delete(url, { withCredentials: true });
    req.subscribe({
      next: () => {
        this.mine.update((l) => method === 'put' ? [...l.filter((x) => x !== id), id] : l.filter((x) => x !== id));
        this.busy.set(false);
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(e?.error?.message || (method === 'put' ? '登記失敗，請稍後再試。' : '取消失敗，請稍後再試。'));
      },
    });
  }
}
