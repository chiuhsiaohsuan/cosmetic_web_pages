import { Component, ElementRef, ViewChild, signal } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { AdminState } from '../admin-state';

export interface CampaignDraft {
  id?: string;
  name: string;
  type: 'bonus_points' | 'free_shipping';
  minimum: number | null;
  bonus: number | null;
  starts: string;
  ends: string;
  notes: string;
}

/** Planning workspace only: never changes points rules, checkout totals or feature flags. */
@Component({
  selector: 'app-campaign-drafts',
  imports: [FormsModule, DecimalPipe, AdminState],
  templateUrl: './campaign-drafts.html',
})
export class CampaignDrafts {
  private readonly popup = dialogs;
  drafts = signal<CampaignDraft[]>([]);
  editorOpen = signal(false);
  error = signal('');
  message = signal('');
  draft!: CampaignDraft;
  @ViewChild('campaignDialog') set dialog(ref: ElementRef<HTMLDialogElement> | undefined) {
    if (ref)
      queueMicrotask(() => {
        if (ref.nativeElement.isConnected && !ref.nativeElement.open) ref.nativeElement.showModal();
      });
  }
  open(row?: CampaignDraft) {
    this.draft = row
      ? { ...row }
      : {
          name: '',
          type: 'bonus_points',
          minimum: null,
          bonus: null,
          starts: '',
          ends: '',
          notes: '',
        };
    this.error.set('');
    this.editorOpen.set(true);
  }
  close() {
    this.editorOpen.set(false);
  }
  reset() {
    this.close();
    this.drafts.set([]);
    this.message.set('');
    this.error.set('');
  }
  private validDate(value: string) {
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value
    );
  }
  save() {
    const d = this.draft;
    if (
      !d.name.trim() ||
      d.name.trim().length > 100 ||
      !['bonus_points', 'free_shipping'].includes(d.type) ||
      !Number.isSafeInteger(d.minimum) ||
      Number(d.minimum) < 1 ||
      Number(d.minimum) > 100000000 ||
      (d.type === 'bonus_points' &&
        (!Number.isSafeInteger(d.bonus) || Number(d.bonus) < 1 || Number(d.bonus) > 100000000))
    ) {
      this.error.set('請填寫活動名稱、正整數消費門檻及加贈點數。');
      return;
    }
    if (!this.validDate(d.starts) || !this.validDate(d.ends) || d.ends < d.starts) {
      this.error.set('請填寫有效的活動起訖日期。');
      return;
    }
    const row = {
      ...d,
      id: d.id || crypto.randomUUID(),
      name: d.name.trim(),
      bonus: d.type === 'bonus_points' ? d.bonus : null,
    };
    this.drafts.update((rows) =>
      d.id ? rows.map((r) => (r.id === d.id ? row : r)) : [...rows, row],
    );
    this.close();
    this.message.set('工作草稿已加入，尚未發布。請匯出保留。');
  }
  async remove(row: CampaignDraft) {
    if (await this.popup.confirm(`移除活動工作草稿「${row.name}」？`, { okText: '移除', danger: true }))
      this.drafts.update((rows) => rows.filter((r) => r.id !== row.id));
  }
  exportDrafts() {
    const data = {
      kind: 'unapproved_campaign_drafts',
      version: 1,
      active: false,
      scope: 'undecided',
      campaigns: this.drafts(),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = '活動規劃草稿.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
