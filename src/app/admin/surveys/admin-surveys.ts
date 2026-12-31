import { Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
import { fadingNotice } from '../admin-notice';
import { AdminTodos } from '../admin-todos';

export interface SurveyRow {
  id: string; builtIn: boolean; title: string; status: 'draft' | 'open' | 'closed'; audience: 'members' | 'anyone'; triggerKind: 'none' | 'service_session' | 'order_completed';
  triggerScope: 'all' | 'products'; linePush: boolean; rewardCouponId: string | null; rewardPoints?: number | null; questions: number; invited: number; responses: number;
  responseRate: number | null; lastAnswerAt: string | null; updatedAt: string | null;
}
export interface StaffScore { id: string; name: string; responses: number; rating: number | null; ratings: number; nps: number | null; npsAnswers: number; low: number; open: number | null; }
export interface LowScore { id: string; surveyId: string; surveyTitle: string; member: string; productName: string | null; resourceName: string | null; submittedAt: string | null; low: string[]; }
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
  private todos = inject(AdminTodos);
  private readonly base = `${environment.adminApiUrl}/surveys`;
  readonly statusLabel = STATUS_LABEL;
  readonly triggerLabel = TRIGGER_LABEL;
  readonly time = taipeiTime;
  rows = signal<SurveyRow[]>([]);
  loading = signal(true);
  busy = signal(false);
  error = signal('');
  message = fadingNotice();
  /** 低分回覆待處理 (089): newest first, the total may be more than the list. */
  low = signal<{ count: number; items: LowScore[] }>({ count: 0, items: [] });
  following = signal<string | null>(null);
  /** 處理備註 typed per 低分回覆 (092), sent with 標示已處理. */
  notes: Record<string, string> = {};

  /** 服務人員評分 (近 90 天, every survey). */
  staff = signal<StaffScore[]>([]);
  staffDays = signal(90);

  constructor() { this.load(); this.loadLow(); this.loadStaff(); }

  loadStaff() {
    this.http.get<{ available: boolean; days: number; items: StaffScore[] }>(`${this.base}/staff-scores`).subscribe({
      next: (r) => { this.staffDays.set(r.days); this.staff.set(r.available ? r.items : []); },
      error: () => this.staff.set([]),
    });
  }

  loadLow() {
    this.http.get<{ available: boolean; count: number; items: LowScore[] }>(`${this.base}/low-scores`).subscribe({
      next: (r) => this.low.set(r.available ? { count: r.count, items: r.items } : { count: 0, items: [] }),
      error: () => this.low.set({ count: 0, items: [] }),
    });
  }
  results(l: LowScore) { this.router.navigate(['/admin/surveys', l.surveyId], { queryParams: { tab: 'results' } }); }
  followUp(l: LowScore) {
    if (this.following()) return;
    this.following.set(l.id);
    this.http.put(`${this.base}/responses/${l.id}/follow-up`, { done: true, ...(this.notes[l.id]?.trim() ? { note: this.notes[l.id].trim() } : {}) }).subscribe({
      next: () => {
        this.following.set(null);
        delete this.notes[l.id];
        this.low.update((x) => ({ count: Math.max(0, x.count - 1), items: x.items.filter((i) => i.id !== l.id) }));
        this.message.set('已標示為已處理');
        this.todos.refresh(true);
        this.loadStaff();
      },
      error: (e: HttpErrorResponse) => { this.following.set(null); this.error.set(e.error?.message || '更新失敗，請稍後再試'); },
    });
  }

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
