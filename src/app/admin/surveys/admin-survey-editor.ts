import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
import { fadingNotice } from '../admin-notice';
import { SurveyQuestionsView } from '../../surveys/survey-questions';
import { Answers, CHOICE_TYPES, QUESTION_GROUPS, QuestionType, SurveyQuestion, TYPE_LABEL, blankAnswers } from '../../surveys/survey-types';
import { STATUS_LABEL, TRIGGER_LABEL } from './admin-surveys';
import { AdminSurveyResults } from './admin-survey-results';
import { downloadQrPng, qrDataUrl } from '../../shared/qr-code';

export interface EditorSurvey {
  id: string; builtIn: boolean; title: string; intro: string | null; thanks: string | null; status: 'draft' | 'open' | 'closed'; audience: 'members' | 'anyone';
  publicCode: string; triggerKind: 'none' | 'service_session' | 'order_completed'; triggerScope: 'all' | 'products'; delayHours: number; openDays: number;
  linePush: boolean; rewardCouponId: string | null; rewardPointCampaignId?: string | null; rewardPoints?: number | null; onePerMember: boolean; version: string; triggerProducts: string[]; questions: SurveyQuestion[]; responses: number;
}
export interface EditorOptions {
  treatments: { id: string; name: string; active: boolean }[]; goods: { id: string; name: string; active: boolean }[];
  coupons: { id: string; name: string; validDays: number }[];
  /** 點數活動 (094) of kind 問卷獎勵 a survey can give; null before 094. */
  pointCampaigns?: { id: string; name: string; points: number; endsAt: string }[] | null;
}
interface Draft {
  title: string; intro: string; thanks: string; audience: 'members' | 'anyone'; triggerKind: EditorSurvey['triggerKind']; triggerScope: 'all' | 'products';
  delayHours: string; openDays: string; linePush: boolean; rewardCouponId: string; rewardPointCampaignId: string; onePerMember: boolean; triggerProducts: string[];
}
/** A question being edited: `key` tracks it in the list (new questions have no id yet). */
export interface EditQuestion extends SurveyQuestion { key: number; }
type Tab = 'edit' | 'send' | 'results';

let nextKey = 1;
const withKey = (q: SurveyQuestion): EditQuestion => ({ ...q, key: nextKey++, help: q.help ?? '', config: q.config ? structuredClone(q.config) : q.config });
/** A new question of a type, with a starting title and options. */
export function newQuestion(type: QuestionType): EditQuestion {
  const q: EditQuestion = { key: nextKey++, id: null, type, title: '', help: '', required: false, config: null };
  if (CHOICE_TYPES.includes(type)) q.config = { options: [{ label: '選項 1' }, { label: '選項 2' }], allowOther: false };
  if (type === 'text') q.config = { format: 'plain' };
  if (type === 'number') q.config = { min: null, max: null };
  if (type === 'rating') q.config = { low: '非常不滿意', high: '非常滿意' };
  if (type === 'nps') q.config = { low: '完全不願意', high: '非常願意' };
  q.title = type === 'section' ? '分類標題' : TYPE_LABEL[type];
  return q;
}

/**
 * 後台 › 問卷 › 編輯 (schema 088), in three steps like SurveyCake: 編輯題目 (questions, with the type panel on the side
 * and a 預覽), 設定與發送 (who answers, 自動發送, LINE, 填寫獎勵, the 公開連結 and 手動發送) and 問卷結果.
 * Once answers exist, a question keeps its type and its options (they can be reworded); a removed one is kept hidden.
 */
@Component({
  selector: 'app-admin-survey-editor',
  imports: [FormsModule, RouterLink, DecimalPipe, NgTemplateOutlet, SurveyQuestionsView, AdminSurveyResults],
  templateUrl: './admin-survey-editor.html',
  styleUrls: ['../promotions/promotions.css', './admin-survey-editor.css'],
})
export class AdminSurveyEditor {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private readonly base = `${environment.adminApiUrl}/surveys`;
  readonly groups = QUESTION_GROUPS;
  readonly allTypes = QUESTION_GROUPS.flatMap((g) => g.types);
  readonly typeLabel = TYPE_LABEL;
  readonly statusLabel = STATUS_LABEL;
  readonly triggerLabel = TRIGGER_LABEL;
  readonly id: string;
  tab = signal<Tab>('edit');
  survey = signal<EditorSurvey | null>(null);
  options = signal<EditorOptions>({ treatments: [], goods: [], coupons: [] });
  questions = signal<EditQuestion[]>([]);
  hiddenQuestions = signal<SurveyQuestion[]>([]);
  draft: Draft = this.toDraft(null);
  selected = signal<number | null>(null);
  /** Where the 「＋ 在此新增題目」 menu is open (a position in the list), if anywhere. */
  insertAt = signal<number | null>(null);
  dirty = signal(false);
  preview = signal(false);
  previewAnswers: Answers = {};
  loading = signal(true);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();

  // ---- 手動發送 ----
  audience = { tier: '', source: '', buyers: 'all', lineOnly: false };
  sendPreview = signal<{ members: number; already: number; toSend: number; line: number; max: number } | null>(null);
  sending = signal(false);
  copied = signal(false);

  readonly answered = computed(() => (this.survey()?.responses ?? 0) > 0);
  readonly publicUrl = computed(() => { const s = this.survey(); return s ? location.origin + '/survey/' + s.publicCode : ''; });
  readonly qrImage = computed(() => qrDataUrl(this.publicUrl()));
  qrError = signal('');

  constructor() {
    this.id = this.route.snapshot.paramMap.get('id') || '';
    const t = this.route.snapshot.queryParamMap.get('tab');
    if (t === 'results' || t === 'send') this.tab.set(t);
    this.load();
  }

  private toDraft(s: EditorSurvey | null): Draft {
    return { title: s?.title ?? '', intro: s?.intro ?? '', thanks: s?.thanks ?? '', audience: s?.audience ?? 'members', triggerKind: s?.triggerKind ?? 'none',
      triggerScope: s?.triggerScope ?? 'all', delayHours: String(s?.delayHours ?? 3), openDays: String(s?.openDays ?? 30), linePush: s?.linePush ?? false,
      rewardCouponId: s?.rewardCouponId ?? '', rewardPointCampaignId: s?.rewardPointCampaignId ?? '', onePerMember: s?.onePerMember ?? true, triggerProducts: [...(s?.triggerProducts ?? [])] };
  }
  private apply(r: { survey: EditorSurvey; options: EditorOptions }) {
    this.survey.set(r.survey);
    this.options.set(r.options);
    this.draft = this.toDraft(r.survey);
    this.questions.set(r.survey.questions.filter((q) => !q.hidden).map(withKey));
    this.hiddenQuestions.set(r.survey.questions.filter((q) => q.hidden));
    this.dirty.set(false);
  }
  load() {
    this.loading.set(true); this.error.set('');
    this.http.get<{ survey: EditorSurvey; options: EditorOptions }>(`${this.base}/${this.id}`).subscribe({
      next: (r) => { this.loading.set(false); this.apply(r); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '問卷暫時無法載入，請稍後再試'); },
    });
  }
  show(tab: Tab) {
    if (tab !== 'edit' && this.dirty() && !confirm('還有修改尚未儲存，確定要離開編輯嗎？（修改會保留在畫面上，記得回來儲存）')) return;
    this.tab.set(tab);
    this.router.navigate([], { queryParams: tab === 'edit' ? {} : { tab }, replaceUrl: true });
  }
  touch() { this.dirty.set(true); }

  // ---- 題目 ----
  /** Adds a question at a position (from 「＋ 在此新增題目」), else after the selected one, else at the end. */
  add(type: QuestionType, position?: number) {
    const q = newQuestion(type), list = [...this.questions()];
    const at = list.findIndex((x) => x.key === this.selected());
    list.splice(position != null ? Math.min(Math.max(position, 0), list.length) : at < 0 ? list.length : at + 1, 0, q);
    this.insertAt.set(null);
    this.questions.set(list);
    this.selected.set(q.key);
    this.touch();
    setTimeout(() => document.getElementById('qe-' + q.key)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
  }
  move(q: EditQuestion, by: -1 | 1) {
    const list = [...this.questions()], i = list.indexOf(q), j = i + by;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.questions.set(list); this.touch();
  }
  copy(q: EditQuestion) {
    const list = [...this.questions()], i = list.indexOf(q);
    const c = withKey({ ...q, id: null, config: q.config?.options ? { ...q.config, options: q.config.options.filter((o) => !o.hidden).map((o) => ({ label: o.label })) } : q.config });
    list.splice(i + 1, 0, c);
    this.questions.set(list); this.selected.set(c.key); this.touch();
  }
  remove(q: EditQuestion) {
    const note = q.id && this.answered() ? '已有人回答的題目會改為「已停用」，問卷結果仍會保留它的答案。' : '';
    if (!confirm('確定刪除「' + (q.title || this.typeLabel[q.type]) + '」？' + note)) return;
    this.questions.update((l) => l.filter((x) => x !== q));
    this.touch();
  }
  /** Can the type of this question still change (no answers yet, or a new question)? */
  typeLocked(q: EditQuestion) { return !!q.id && this.answered(); }
  changeType(q: EditQuestion, type: QuestionType) {
    const fresh = newQuestion(type);
    const keepOptions = CHOICE_TYPES.includes(type) && q.config?.options;
    q.type = type;
    q.config = keepOptions ? { options: q.config!.options, allowOther: !!q.config!.allowOther } : fresh.config;
    if (type === 'section') q.required = false;
    this.questions.update((l) => [...l]); this.touch();
  }
  addOption(q: EditQuestion) {
    const options = q.config!.options!;
    options.push({ label: '選項 ' + (options.filter((o) => !o.hidden).length + 1) });
    this.touch();
  }
  removeOption(q: EditQuestion, i: number) {
    const options = q.config!.options!;
    if (options[i].id && this.answered()) options[i].hidden = true;
    else options.splice(i, 1);
    this.touch();
  }
  restoreOption(q: EditQuestion, i: number) { q.config!.options![i].hidden = false; this.touch(); }
  visibleOptions(q: EditQuestion) { return (q.config?.options ?? []).filter((o) => !o.hidden).length; }
  /** Puts a hidden (already answered) question back. */
  restoreQuestion(q: SurveyQuestion) {
    this.hiddenQuestions.update((l) => l.filter((x) => x !== q));
    this.questions.update((l) => [...l, withKey({ ...q, hidden: false })]);
    this.touch();
  }
  number(q: EditQuestion, i: number) { return this.questions().slice(0, i + 1).filter((x) => x.type !== 'section').length; }

  togglePreview() {
    if (!this.preview()) this.previewAnswers = blankAnswers(this.previewQuestions());
    this.preview.update((v) => !v);
  }
  /** The questions as a respondent sees them (ids for the form only). */
  previewQuestions(): SurveyQuestion[] {
    return this.questions().map((q) => ({ ...q, id: q.id || 'new' + q.key,
      config: q.config?.options ? { ...q.config, options: q.config.options.filter((o) => !o.hidden).map((o, k) => ({ id: o.id || 'n' + k, label: o.label })) } : q.config }));
  }

  // ---- 設定 ----
  pickProduct(id: string, on: boolean) {
    const list = this.draft.triggerProducts.filter((x) => x !== id);
    this.draft.triggerProducts = on ? [...list, id] : list;
    this.touch();
  }
  /** Whether the chosen 點數活動 is still one that can be picked (it may have ended or been switched off). */
  listed(campaigns: { id: string }[], id: string) { return campaigns.some((p) => p.id === id); }
  products() { return this.draft.triggerKind === 'service_session' ? this.options().treatments : this.options().goods; }
  triggerChanged() { this.draft.triggerProducts = []; this.touch(); }

  body() {
    const d = this.draft;
    return {
      title: d.title, intro: d.intro, thanks: d.thanks, audience: d.audience, triggerKind: d.triggerKind, triggerScope: d.triggerScope,
      delayHours: Number(String(d.delayHours).trim()), openDays: Number(String(d.openDays).trim()), linePush: d.linePush,
      rewardCouponId: d.rewardCouponId || null, ...(this.options().pointCampaigns ? { rewardPointCampaignId: d.rewardPointCampaignId || null } : {}), onePerMember: d.onePerMember, triggerProducts: d.triggerProducts,
      questions: this.questions().map((q) => ({ id: q.id || null, type: q.type, title: q.title, help: q.help || null, required: !!q.required,
        config: q.config?.min !== undefined || q.config?.max !== undefined ? { ...q.config, min: blankNumber(q.config?.min), max: blankNumber(q.config?.max) } : q.config })),
      expectedVersion: this.survey()?.version,
    };
  }
  save(then?: () => void) {
    if (this.saving()) return;
    this.saving.set(true); this.error.set('');
    this.http.put<{ survey: EditorSurvey; options: EditorOptions }>(`${this.base}/${this.id}`, this.body()).subscribe({
      next: (r) => { this.saving.set(false); this.apply(r); this.message.set('已儲存問卷'); then?.(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '儲存失敗，請稍後再試'); },
    });
  }
  setStatus(status: 'open' | 'closed' | 'draft') {
    const s = this.survey();
    if (!s || this.saving()) return;
    const ask = status === 'open' ? (s.triggerKind !== 'none' ? '發布後，系統會開始自動發送這份問卷。確定發布？' : '確定發布這份問卷？')
      : status === 'closed' ? '結束後就不能再填寫，自動發送也會停止。確定結束？' : '改回草稿後就不能填寫。確定改回草稿？';
    if (!confirm(ask)) return;
    const go = () => {
      this.saving.set(true); this.error.set('');
      this.http.put<{ survey: EditorSurvey; options: EditorOptions }>(`${this.base}/${this.id}/status`, { status, expectedVersion: this.survey()?.version }).subscribe({
        next: (r) => { this.saving.set(false); this.apply(r); this.message.set(status === 'open' ? '問卷已發布' : status === 'closed' ? '問卷已結束' : '已改回草稿'); },
        error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '操作失敗，請稍後再試'); },
      });
    };
    if (this.dirty()) this.save(go); else go();
  }

  // ---- 分享與手動發送 ----
  copyLink() {
    navigator.clipboard?.writeText(this.publicUrl()).then(() => { this.copied.set(true); setTimeout(() => this.copied.set(false), 2000); }, () => undefined);
  }
  downloadQr() {
    const s = this.survey();
    if (!s) return;
    const name = (s.title || '問卷').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
    this.qrError.set('');
    downloadQrPng(this.publicUrl(), name + '-QRCode.png').catch(() => this.qrError.set('QR Code 下載失敗，請改用其他瀏覽器再試一次'));
  }
  private params() {
    const a = this.audience, p: Record<string, string> = { buyers: a.buyers };
    if (a.tier) p['tier'] = a.tier;
    if (a.source) p['source'] = a.source;
    if (a.lineOnly) p['lineOnly'] = 'true';
    return p;
  }
  countAudience() {
    this.sendPreview.set(null); this.error.set('');
    this.http.get<{ members: number; already: number; toSend: number; line: number; max: number }>(`${this.base}/${this.id}/send-preview`, { params: this.params() }).subscribe({
      next: (r) => this.sendPreview.set(r),
      error: (e: HttpErrorResponse) => this.error.set(e.error?.message || '無法計算人數，請稍後再試'),
    });
  }
  send() {
    const p = this.sendPreview();
    if (!p || !p.toSend || this.sending()) return;
    const line = p.line ? `，其中約 ${p.line} 位會同時收到 LINE（占用 LINE 每月則數）` : '';
    if (!confirm(`確定發送給 ${p.toSend} 位會員${line}？`)) return;
    this.sending.set(true); this.error.set('');
    this.http.post<{ sent: number; skipped: number }>(`${this.base}/${this.id}/send`, { ...this.params(), lineOnly: this.audience.lineOnly }).subscribe({
      next: (r) => { this.sending.set(false); this.sendPreview.set(null); this.message.set(`已發送給 ${r.sent} 位會員` + (r.skipped ? `（${r.skipped} 位先前已發送過，略過）` : '')); },
      error: (e: HttpErrorResponse) => { this.sending.set(false); this.error.set(e.error?.message || '發送失敗，請稍後再試'); },
    });
  }
}

const blankNumber = (v: unknown) => (v == null || String(v).trim() === '' ? null : Number(v));
