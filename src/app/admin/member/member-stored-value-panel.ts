import { Component, effect, inject, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { StoredValueApi } from '../../services/stored-value';

/** 儲值金 (091) in 後台 › 會員管理 › 查看: the balance, and a link to the member's history in 後台 › 儲值金. Hidden before 091. */
@Component({
  selector: 'app-member-stored-value-panel',
  imports: [DecimalPipe, RouterLink],
  template: `@if (balance(); as b) {
    <section class="sv-panel" aria-labelledby="sv-panel-title">
      <h4 id="sv-panel-title">儲值金</h4>
      <p class="now">可用餘額 NT$ {{ b.total | number: '1.0-0' }}
        <small>本金 NT$ {{ b.principal | number: '1.0-0' }} / 贈送金 NT$ {{ b.bonus | number: '1.0-0' }}</small></p>
      <a class="link" [routerLink]="['/admin/stored-value']" [queryParams]="{ member: userId() }">查看儲值金明細 / 門市儲值</a>
    </section>
  }`,
  styles: `
    .sv-panel { margin-top: 18px; padding-top: 14px; border-top: 1px solid #e6ebe4; }
    .sv-panel h4 { margin: 0 0 8px; }
    .now { margin: 0 0 8px; font-weight: 600; }
    .now small { margin-left: 8px; color: #5d6b60; font-weight: 400; }
    .link { font-size: 14px; }
  `,
})
export class MemberStoredValuePanel {
  private api = inject(StoredValueApi);
  readonly userId = input.required<string>();
  readonly balance = signal<{ principal: number; bonus: number; total: number } | null>(null);
  constructor() {
    effect(() => { void this.load(this.userId()); });
  }
  private async load(id: string) {
    this.balance.set(null);
    try {
      const d = await this.api.account(id);
      if (this.userId() === id) this.balance.set({ principal: d.principal, bonus: d.bonus, total: d.total });
    } catch { /* before 091, or no access: the panel stays hidden */ }
  }
}
