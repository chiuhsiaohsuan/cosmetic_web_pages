import { Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
import { fadingNotice } from '../admin-notice';

export interface FollowupSettings { packageIdleDays: number; version: string; }
export interface RevisitRow { productId: string; name: string; active: boolean; revisitDays: number | null; }
interface RevisitForm extends RevisitRow { draft: string; saving: boolean; }
interface SettingsResponse { settings: FollowupSettings; sent: { packages: number; revisits: number }; treatments: RevisitRow[]; }

/**
 * 後台 › 回訪提醒 (schema 088): 包堂剩餘堂數提醒 and 每項療程的回訪天數, with how many went out in the last 30 days.
 * (問卷, including the 療程體驗問卷: 後台 › 問卷.)
 */
@Component({
  selector: 'app-service-followups-admin',
  imports: [FormsModule, DecimalPipe, RouterLink],
  templateUrl: './service-followups-admin.html',
  styleUrls: ['../reports/sales-report.css', './service-followups-admin.css'],
})
export class ServiceFollowupsAdmin {
  private http = inject(HttpClient);
  private readonly base = `${environment.adminApiUrl}/service-followups`;
  settings = signal<FollowupSettings | null>(null);
  sent = signal<{ packages: number; revisits: number } | null>(null);
  form = { packageIdleDays: '60' };
  revisits = signal<RevisitForm[]>([]);
  error = signal('');
  loading = signal(false);
  saving = signal(false);
  message = fadingNotice();

  constructor() { this.load(); }

  load() {
    this.loading.set(true); this.error.set('');
    this.http.get<SettingsResponse>(`${this.base}/settings`).subscribe({
      next: (r) => { this.loading.set(false); this.apply(r); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '設定載入失敗'); },
    });
  }
  private apply(r: SettingsResponse) {
    this.settings.set(r.settings);
    this.sent.set(r.sent);
    this.form = { packageIdleDays: String(r.settings.packageIdleDays) };
    this.revisits.set(r.treatments.map((t) => ({ ...t, draft: t.revisitDays == null ? '' : String(t.revisitDays), saving: false })));
  }
  save() {
    const s = this.settings();
    if (!s || this.saving()) return;
    this.saving.set(true); this.error.set('');
    this.http.put<SettingsResponse>(`${this.base}/settings`, { packageIdleDays: Number(String(this.form.packageIdleDays).trim()), expectedVersion: s.version }).subscribe({
      next: (r) => { this.saving.set(false); this.apply(r); this.message.set('已儲存包堂提醒設定'); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '儲存失敗，請稍後再試'); },
    });
  }
  saveRevisit(row: RevisitForm) {
    if (row.saving) return;
    const draft = String(row.draft ?? '').trim();
    row.saving = true; this.error.set('');
    this.http.put<{ productId: string; revisitDays: number | null }>(`${this.base}/revisit/${row.productId}`, { revisitDays: draft === '' ? null : Number(draft) }).subscribe({
      next: (r) => {
        row.saving = false; row.revisitDays = r.revisitDays; row.draft = r.revisitDays == null ? '' : String(r.revisitDays);
        this.revisits.update((list) => [...list]);
        this.message.set(r.revisitDays == null ? '「' + row.name + '」不寄回訪提醒' : '「' + row.name + '」完成 ' + r.revisitDays + ' 天後提醒回訪');
      },
      error: (e: HttpErrorResponse) => { row.saving = false; this.revisits.update((list) => [...list]); this.error.set(e.error?.message || '儲存失敗，請稍後再試'); },
    });
  }
  changed(row: RevisitForm) { return String(row.draft ?? '').trim() !== (row.revisitDays == null ? '' : String(row.revisitDays)); }
}
