import { Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { environment } from '../../enviroments/enviroment';

export interface PendingSurvey {
  token: string; title: string; productName: string | null; sessionNo: number | null; sessionsTotal: number | null;
  invitedAt: string | null; expiresAt: string | null; reward: boolean; rewardPoints?: number | null;
}
export interface SurveyList { available: boolean; pending: PendingSurvey[]; answered: number; }

/**
 * 會員中心 › 問卷 (schema 088): the surveys the member was invited to and has not answered yet (after a treatment
 * session, a completed order, or sent by the shop). Each opens the 填寫 page.
 */
@Component({
  selector: 'app-member-surveys',
  imports: [RouterLink],
  template: `<section class="surveys" aria-labelledby="surveys-title">
    <h2 id="surveys-title">問卷</h2>
    <p class="lead">邀請您分享療程體驗與使用心得。您的意見只會用於改善服務，不會公開。</p>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    @if (!data() && !error()) { <p role="status">正在讀取…</p> }
    @if (data(); as d) {
      @if (!d.available) { <p class="note">問卷即將推出，敬請期待。</p> }
      @else if (!d.pending.length) {
        <p class="note">目前沒有待填寫的問卷。@if (d.answered) { 您已填寫 {{ d.answered }} 份問卷，謝謝您！ }</p>
      } @else {
        <ul class="list">
          @for (s of d.pending; track s.token) {
            <li class="card">
              <div>
                <h3>{{ s.title }}</h3>
                @if (s.productName) { <p class="about">{{ s.productName }}@if (s.sessionNo && (s.sessionsTotal ?? 0) > 1) {・第 {{ s.sessionNo }} / {{ s.sessionsTotal }} 堂}</p> }
                <p class="meta">請於 {{ date(s.expiresAt) }} 前填寫@if (s.rewardPoints) {<span class="gift">填寫送 {{ s.rewardPoints.toLocaleString('en-US') }} 點</span>} @else if (s.reward) {<span class="gift">填寫送優惠券</span>}</p>
              </div>
              <a class="button" [routerLink]="['/survey/i', s.token]">填寫問卷</a>
            </li>
          }
        </ul>
      }
    }
  </section>`,
  styles: `
    a.button { flex: none; display: inline-block; padding: 8px 20px; border-radius: 18px; background: #2f5a3c; color: #fff; text-decoration: none; white-space: nowrap; }
    .surveys h2 { margin: 0 0 8px; }
    .lead { margin: 0 0 18px; color: #5d6b60; }
    .list { margin: 0; padding: 0; list-style: none; display: grid; gap: 14px; }
    .card { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 18px 20px; border: 1px solid #dce2d8;
      border-radius: 12px; background: #fff; }
    .card h3 { margin: 0; font-size: 17px; }
    .about { margin: 4px 0 0; color: #4d6b57; font-size: 15px; }
    .meta { margin: 4px 0 0; color: #5d6b60; font-size: 14px; }
    .gift { margin-left: 8px; padding: 1px 8px; border-radius: 4px; background: #fbf4e6; color: #6b4e16; font-size: 12px; }
    .note { color: #5d6b60; }
    .error { color: #b3261e; }
  `,
})
export class MemberSurveys {
  private http = inject(HttpClient);
  data = signal<SurveyList | null>(null);
  error = signal('');

  constructor() {
    this.http.get<SurveyList>(`${environment.apiUrl}/member/surveys`).subscribe({
      next: (r) => this.data.set(r),
      error: (e: HttpErrorResponse) => this.error.set(e.error?.message || '問卷暫時無法使用，請稍後再試'),
    });
  }
  /** Taipei calendar date. */
  date(iso: string | null) { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '/') : ''; }
}
