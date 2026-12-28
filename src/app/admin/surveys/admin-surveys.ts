import { Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
import { fadingNotice } from '../admin-notice';

export interface SurveyRow {
  id: string; builtIn: boolean; title: string; status: 'draft' | 'open' | 'closed'; audience: 'members' | 'anyone'; triggerKind: 'none' | 'service_session' | 'order_completed';
  triggerScope: 'all' | 'products'; linePush: boolean; rewardCouponId: string | null; questions: number; invited: number; responses: number;
  responseRate: number | null; lastAnswerAt: string | null; updatedAt: string | null;
}
export const STATUS_LABEL: Record<SurveyRow['status'], string> = { draft: '草稿', open: '開放中', closed: '已結束' };
export const TRIGGER_LABEL: Record<SurveyRow['triggerKind'], string> = { none: '手動發送 / 公開連結', service_session: '每堂療程完成後', order_completed: '商品訂單完成後' };
export const taipeiTime = (iso: string | null) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/') : ''; };

/** 後台 › 問卷 (schema 088): every survey, its status, how it is sent and how many answered. */
@Component({
  selector: 'app-admin-surveys',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './admin-surveys.html',
  styleUrls: ['../promotions/promotions.css', './admin-surveys.css'],
})
export class AdminSurveys {
  private http = inject(HttpClient);
  private router = inject(Router);
  private readonly base = `${environment.adminApiUrl}/surveys`;
  readonly statusLabel = STATUS_LABEL;
  readonly triggerLabel = TRIGGER_LABEL;
  readonly time = taipeiTime;
  rows = signal<SurveyRow[]>([]);
  loading = signal(true);
  busy = signal(false);
  error = signal('');
  message = fadingNotice();

  constructor() { this.load(); }

  load() {
    this.loading.set(true); this.error.set('');
    this.http.get<{ items: SurveyRow[] }>(this.base).subscribe({
      next: (r) => { this.rows.set(r.items); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '問卷暫時無法載入，請稍後再試'); },
    });
  }
  open(s: SurveyRow, tab: 'edit' | 'results') { this.router.navigate(['/admin/surveys', s.id], tab === 'results' ? { queryParams: { tab } } : {}); }
  create() {
    if (this.busy()) return;
    this.busy.set(true);
    this.http.post<{ id: string }>(this.base, { title: '未命名問卷', questions: [] }).subscribe({
      next: (r) => { this.busy.set(false); this.router.navigate(['/admin/surveys', r.id]); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.error.set(e.error?.message || '新增失敗，請稍後再試'); },
    });
  }
  duplicate(s: SurveyRow) {
    if (this.busy()) return;
    this.busy.set(true);
    this.http.post<{ id: string }>(`${this.base}/${s.id}/duplicate`, {}).subscribe({
      next: (r) => { this.busy.set(false); this.message.set('已複製為新的草稿'); this.router.navigate(['/admin/surveys', r.id]); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.error.set(e.error?.message || '複製失敗，請稍後再試'); },
    });
  }
  remove(s: SurveyRow) {
    if (this.busy() || !confirm('確定刪除「' + s.title + '」？')) return;
    this.busy.set(true);
    this.http.delete(`${this.base}/${s.id}`).subscribe({
      next: () => { this.busy.set(false); this.message.set('已刪除「' + s.title + '」'); this.rows.update((l) => l.filter((x) => x.id !== s.id)); },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.error.set(e.error?.message || '刪除失敗，請稍後再試'); },
    });
  }
}
