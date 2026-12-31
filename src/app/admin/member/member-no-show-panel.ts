import { Component, effect, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../enviroments/enviroment';

export interface NoShowSummary { total: number; deducted: number; lastAt: string | null }

/** 療程未到 (093) in 後台 › 會員管理 › 查看: how many times the member did not come. Hidden before 093. */
@Component({
  selector: 'app-member-no-show-panel',
  imports: [DatePipe],
  template: `@if (summary(); as s) {
    <section class="ns-panel" aria-labelledby="ns-panel-title">
      <h4 id="ns-panel-title">療程未到</h4>
      @if (s.total) {
        <p class="now">共 {{ s.total }} 次<small>扣堂 {{ s.deducted }} 次 / 未扣堂 {{ s.total - s.deducted }} 次・最近 {{ s.lastAt | date: 'yyyy/MM/dd' : '+0800' }}</small></p>
      } @else { <p class="now">沒有未到紀錄</p> }
    </section>
  }`,
  styles: `
    .ns-panel { margin-top: 18px; padding-top: 14px; border-top: 1px solid #e6ebe4; }
    .ns-panel h4 { margin: 0 0 8px; }
    .now { margin: 0; font-weight: 600; }
    .now small { margin-left: 8px; color: #5d6b60; font-weight: 400; }
  `,
})
export class MemberNoShowPanel {
  private http = inject(HttpClient);
  readonly userId = input.required<string>();
  readonly summary = signal<NoShowSummary | null>(null);
  constructor() {
    effect(() => { void this.load(this.userId()); });
  }
  private async load(id: string) {
    this.summary.set(null);
    try {
      const d = await firstValueFrom(this.http.get<{ summary: NoShowSummary | null }>(environment.apiUrl + '/commerce/admin/members/' + encodeURIComponent(id) + '/no-shows'));
      if (this.userId() === id) this.summary.set(d.summary);
    } catch { /* before 093, or no access: the panel stays hidden */ }
  }
}
