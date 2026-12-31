import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';
import { taipeiDate } from '../orders/admin-cod-report';
import { downloadText } from '../products/inventory-export';
import { TYPE_LABEL, QuestionType } from '../../surveys/survey-types';
import { taipeiTime } from './admin-surveys';
import { AdminTodos } from '../admin-todos';

interface Score { questionId: string; average: number | null; nps: number | null; answered: number; }
interface Group { id: string | null; name: string; responses: number; scores: Score[]; }
export interface QuestionResult {
  id: string; type: QuestionType; title: string; hidden: boolean; answered: number;
  options?: { id: string; label: string; hidden: boolean; count: number }[]; others?: { text: string; submittedAt: string; member: string }[];
  average?: number | null; nps?: number | null; promoters?: number | null; detractors?: number | null; spread?: { score: number; count: number }[];
  min?: number | null; max?: number | null; texts?: { text: string; submittedAt: string; member: string; productName: string | null }[];
}
export interface SurveyResults {
  survey: { id: string; title: string; status: string; triggerKind: string; audience: string };
  totals: { responses: number; viaInvitation: number; viaLink: number; members: number; invited: number; invitedAnswered: number; responseRate: number | null; rewarded: number };
  scoredQuestions: { id: string; title: string; type: 'rating' | 'nps' }[];
  byProduct: Group[]; byResource: Group[]; questions: QuestionResult[];
  filters: { products: { id: string; name: string }[]; resources: { id: string; name: string }[] };
}
export interface ResponseRow { id: string; via: string; member: string; productName: string | null; resourceName: string | null; submittedAt: string; rewarded: boolean; answers: Record<string, unknown>; lowScore?: boolean; followedUpAt?: string | null; followUpNote?: string | null; }
interface ResponsePage { page: number; more: boolean; lowReady?: boolean; noteReady?: boolean; items: ResponseRow[]; }
/** 低分 (schema 089): 1–2 顆星 or 推薦分數 0–6. */
export const isLowAnswer = (type: QuestionType, v: unknown) => typeof v === 'number' && ((type === 'rating' && v <= 2) || (type === 'nps' && v <= 6));
const shift = (d: string, days: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };

/**
 * 後台 › 問卷 › 問卷結果 (schema 088): for a date range (and a product / 服務人員 / way in), the response counts, each
 * question's answers (option counts, average and spread, NPS, the newest texts), comparisons per treatment / product
 * and per 服務人員, every answer one by one, and a CSV for Excel.
 */
@Component({
  selector: 'app-admin-survey-results',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './admin-survey-results.html',
  styleUrls: ['../reports/sales-report.css', './admin-survey-results.css'],
})
export class AdminSurveyResults implements OnInit {
  private http = inject(HttpClient);
  private todos = inject(AdminTodos);
  surveyId = input.required<string>();
  readonly typeLabel = TYPE_LABEL;
  readonly time = taipeiTime;
  readonly presets = [{ id: '30', label: '近 30 天' }, { id: '90', label: '近 90 天' }, { id: '365', label: '近 12 個月' }];
  preset = signal('90');
  from = shift(taipeiDate(), -89);
  to = taipeiDate();
  productId = '';
  resourceId = '';
  via = '';
  report = signal<SurveyResults | null>(null);
  loading = signal(false);
  error = signal('');
  view = signal<'summary' | 'responses'>('summary');
  page = signal<ResponsePage | null>(null);
  pageLoading = signal(false);
  exporting = signal(false);
  /** 回覆明細: only the 低分 answers (089). */
  onlyLow = false;
  following = signal<string | null>(null);
  /** 處理備註 typed per 低分回覆 (092), sent with 標示已處理. */
  notes: Record<string, string> = {};
  readonly isLow = (q: QuestionResult, v: unknown) => isLowAnswer(q.type, v);
  readonly answerable = computed(() => (this.report()?.questions ?? []));

  private get base() { return `${environment.adminApiUrl}/surveys/${this.surveyId()}`; }
  ngOnInit() { this.load(); }

  pick(id: string) { this.preset.set(id); this.to = taipeiDate(); this.from = shift(this.to, -(Number(id) - 1)); this.load(); }
  custom() { this.preset.set(''); this.load(); }
  private params(extra: Record<string, string> = {}) {
    const p: Record<string, string> = { from: this.from, to: this.to, ...extra };
    if (this.productId) p['productId'] = this.productId;
    if (this.resourceId) p['resourceId'] = this.resourceId;
    if (this.via) p['via'] = this.via;
    return p;
  }
  load() {
    if (!this.from || !this.to) return this.error.set('請選擇開始與結束日期');
    this.loading.set(true); this.error.set('');
    this.http.get<SurveyResults>(`${this.base}/report`, { params: this.params() }).subscribe({
      next: (r) => { this.report.set(r); this.loading.set(false); if (this.view() === 'responses') this.loadPage(1); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '問卷結果暫時無法載入，請稍後再試'); },
    });
  }
  showResponses() { this.view.set('responses'); if (!this.page()) this.loadPage(1); }
  loadPage(n: number) {
    this.pageLoading.set(true);
    this.http.get<ResponsePage>(`${this.base}/responses`, { params: this.params({ page: String(n), ...(this.onlyLow ? { low: '1' } : {}) }) }).subscribe({
      next: (r) => { this.page.set(r); this.pageLoading.set(false); },
      error: (e: HttpErrorResponse) => { this.pageLoading.set(false); this.error.set(e.error?.message || '回覆明細暫時無法載入'); },
    });
  }
  /** 標示已處理 / 改回待處理 for one 低分回覆 (089). */
  followUp(row: ResponseRow, done: boolean) {
    if (this.following()) return;
    this.following.set(row.id); this.error.set('');
    const note = done ? this.notes[row.id]?.trim() : '';
    this.http.put<{ followedUpAt: string | null; followUpNote?: string | null }>(`${environment.adminApiUrl}/surveys/responses/${row.id}/follow-up`, { done, ...(note ? { note } : {}) }).subscribe({
      next: (r) => {
        this.following.set(null);
        delete this.notes[row.id];
        this.page.update((p) => p && { ...p, items: p.items.map((x) => (x.id === row.id ? { ...x, followedUpAt: r.followedUpAt, followUpNote: r.followUpNote ?? null } : x)) });
        this.todos.refresh(true);
      },
      error: (e: HttpErrorResponse) => { this.following.set(null); this.error.set(e.error?.message || '更新失敗，請稍後再試'); },
    });
  }
  exportCsv() {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.http.get(`${this.base}/export`, { params: this.params(), responseType: 'text' }).subscribe({
      next: (csv) => { this.exporting.set(false); downloadText(csv, `${this.report()?.survey.title || '問卷'}_${this.from.replace(/-/g, '')}-${this.to.replace(/-/g, '')}.csv`); },
      error: () => { this.exporting.set(false); this.error.set('匯出失敗，請稍後再試'); },
    });
  }

  max(list: { count: number }[] | undefined) { return Math.max(1, ...(list ?? []).map((x) => x.count)); }
  pct(n: number, total: number) { return total ? Math.round((n / total) * 1000) / 10 : 0; }
  avg(v: number | null | undefined) { return v == null ? '—' : (Math.round(v * 10) / 10).toFixed(1); }
  nps(v: number | null | undefined) { return v == null ? '—' : (v > 0 ? '+' : '') + v; }
  score(g: Group, id: string) { return g.scores.find((s) => s.questionId === id); }
  /** One answer as text (回覆明細). */
  answer(q: QuestionResult, v: unknown): string {
    if (v == null || v === '') return '';
    const label = (id: string) => q.options?.find((o) => o.id === id)?.label ?? id;
    if (q.type === 'multi') { const c = v as { choices?: string[]; other?: string }; return [...(c.choices ?? []).map(label), ...(c.other ? ['其他：' + c.other] : [])].join('、'); }
    if (q.type === 'single' || q.type === 'dropdown') { const c = v as { choice?: string; other?: string }; return c.choice === 'other' ? '其他：' + (c.other ?? '') : label(c.choice ?? ''); }
    if (q.type === 'rating') return v + ' / 5';
    if (q.type === 'nps') return v + ' / 10';
    return String(v);
  }
}
