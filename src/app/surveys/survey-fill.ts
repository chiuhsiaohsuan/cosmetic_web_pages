import { Component, ElementRef, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { environment } from '../../enviroments/enviroment';
import { SurveyQuestionsView } from './survey-questions';
import { Answers, SurveyQuestion, answersPayload, blankAnswers, missingRequired } from './survey-types';

export interface SurveyForm {
  state: 'open' | 'answered' | 'expired' | 'closed' | 'login';
  title: string; intro: string | null; thanks: string | null; audience: 'members' | 'anyone';
  about: { productName: string; sessionNo: number | null; sessionsTotal: number | null } | null;
  expiresAt: string | null;
  /** A coupon (by name), points (094), or both. */
  reward: { name: string | null; points?: number | null; needsLogin: boolean } | null;
  questions: SurveyQuestion[];
}

/**
 * 填寫問卷 (schema 088): /survey/i/<token> (a member's own invitation, from 會員中心 or LINE; no sign-in needed) and
 * /survey/<code> (the survey's 公開連結; members-only surveys ask the visitor to sign in).
 */
@Component({
  selector: 'app-survey-fill',
  imports: [FormsModule, RouterLink, SurveyQuestionsView],
  template: `<section class="fill" aria-labelledby="survey-title">
    <p class="back-row"><button type="button" class="back" (click)="back()">‹ 返回</button></p>
    @if (!form() && !loadError()) { <p role="status" class="center">正在讀取問卷…</p> }
    @if (loadError()) { <div class="card"><h1 id="survey-title">問卷</h1><p class="error" role="alert">{{ loadError() }}</p></div> }
    @if (form(); as f) {
      <div class="card">
        <h1 id="survey-title">{{ f.title }}</h1>
        @if (f.about) {
          <p class="about">{{ f.about.productName }}@if (f.about.sessionNo && (f.about.sessionsTotal ?? 0) > 1) {・第 {{ f.about.sessionNo }} / {{ f.about.sessionsTotal }} 堂}</p>
        }
        @if (done()) {
          <div class="thanks" role="status" tabindex="-1">
            <p>{{ done()!.thanks || '感謝您的填寫！' }}</p>
            @if (done()!.reward; as r) {
              @if (r.name) { <p class="gift">已送出「{{ r.name }}」到您的會員帳號，可至會員中心「我的優惠券」查看。</p> }
              @if (r.points) { <p class="gift">已送出 {{ r.points.toLocaleString('en-US') }} 點到您的會員帳號，可至會員中心「我的點數」查看。</p> }
            }
          </div>
          <p class="center"><a class="button secondary" routerLink="/">回到首頁</a></p>
        } @else {
          @switch (f.state) {
            @case ('answered') { <p class="state">這份問卷已經填寫過了，謝謝您！</p> }
            @case ('expired') { <p class="state">這份問卷已超過填寫期限，謝謝您的關注。</p> }
            @case ('closed') { <p class="state">這份問卷已經結束，謝謝您的關注。</p> }
            @case ('login') {
              <p class="state">這份問卷限會員填寫，請先登入。</p>
              <p class="center"><a class="button" routerLink="/login" [queryParams]="{ returnUrl: here }">登入會員</a></p>
            }
            @default {
              @if (f.intro) { <p class="intro">{{ f.intro }}</p> }
              @if (f.reward) {
                <p class="reward">@if (f.reward.needsLogin) {登入會員後填寫，完成可獲得{{ rewardText(f.reward) }}。<a routerLink="/login" [queryParams]="{ returnUrl: here }">登入會員</a>}
                  @else {填寫完成可獲得{{ rewardText(f.reward) }}。}</p>
              }
              @if (f.expiresAt) { <p class="meta">請於 {{ date(f.expiresAt) }} 前填寫</p> }
              <form (ngSubmit)="send()" novalidate data-form-guard="custom" [attr.aria-label]="f.title">
                <app-survey-questions [questions]="f.questions" [answers]="answers" [errorId]="errorId()" [errorText]="error()" />
                @if (error() && !errorId()) { <p class="error" role="alert">{{ error() }}</p> }
                <div class="actions"><button type="submit" [disabled]="sending()">{{ sending() ? '送出中…' : '送出問卷' }}</button></div>
              </form>
              <p class="privacy">您的回覆只用於改善我們的服務，不會公開。</p>
            }
          }
        }
      </div>
    }
  </section>`,
  styles: `
    .fill { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
    .back-row { margin: 0 0 10px; }
    .back { padding: 6px 4px; border: 0; background: none; color: #4d6b57; font: inherit; font-size: 15px; cursor: pointer; }
    .back:hover { color: #2f5a3c; text-decoration: underline; }
    .card { padding: 28px 28px 32px; border: 1px solid #dce2d8; border-radius: 14px; background: #fff; }
    h1 { margin: 0 0 6px; font-size: 24px; color: #2f3b33; text-align: center; }
    .about { margin: 0 0 12px; color: #4d6b57; text-align: center; font-weight: 600; }
    .intro { margin: 12px 0; color: #3d4a41; line-height: 1.8; white-space: pre-wrap; }
    .meta { margin: 0 0 18px; color: #5d6b60; font-size: 14px; }
    .reward { margin: 0 0 12px; padding: 10px 14px; border-radius: 8px; background: #fbf4e6; color: #6b4e16; }
    .reward a { margin-left: 8px; }
    form { display: grid; gap: 24px; margin-top: 18px; }
    .actions { display: flex; justify-content: center; }
    .actions button, a.button { display: inline-block; min-width: 160px; padding: 10px 24px; border: 0; border-radius: 22px; background: #2f5a3c; color: #fff; font: inherit; text-align: center; text-decoration: none; cursor: pointer; }
    .actions button:disabled { opacity: .6; cursor: default; }
    a.button.secondary { background: #fff; color: #2f5a3c; border: 1px solid #2f5a3c; }
    .state { margin: 18px 0; text-align: center; color: #3d4a41; }
    .thanks { margin: 18px 0; padding: 16px 18px; border-radius: 10px; background: #eef5ef; color: #2f4b3c; text-align: center; }
    .thanks p { margin: 0; white-space: pre-wrap; }
    .thanks .gift { margin-top: 8px; font-size: 14px; }
    .privacy { margin: 18px 0 0; color: #5d6b60; font-size: 13px; text-align: center; }
    .center { text-align: center; }
    .error { color: #b3261e; }
    @media (max-width: 560px) { .card { padding: 20px 16px 24px; } h1 { font-size: 21px; } }
  `,
})
export class SurveyFill {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private host = inject(ElementRef<HTMLElement>);
  private readonly url: string;
  readonly here: string;
  form = signal<SurveyForm | null>(null);
  loadError = signal('');
  error = signal('');
  errorId = signal<string | null>(null);
  sending = signal(false);
  done = signal<{ thanks: string | null; reward: { name: string | null; points?: number | null } | null } | null>(null);
  private location = inject(Location);
  answers: Answers = {};

  constructor() {
    const p = this.route.snapshot.paramMap;
    const token = p.get('token'), code = p.get('code');
    this.url = `${environment.apiUrl}/surveys/` + (token ? 'i/' + encodeURIComponent(token) : 'p/' + encodeURIComponent(code || ''));
    this.here = this.router.url.split('#')[0];
    this.http.get<SurveyForm>(this.url).subscribe({
      next: (f) => { this.answers = blankAnswers(f.questions); this.form.set(f); },
      error: (e: HttpErrorResponse) => this.loadError.set(e.status === 404 ? '找不到這份問卷，請確認連結是否正確。' : e.error?.message || '問卷暫時無法開啟，請稍後再試'),
    });
  }

  send() {
    const f = this.form();
    if (!f || this.sending()) return;
    const missing = missingRequired(f.questions, this.answers);
    if (missing) return this.fail('請回答「' + missing.title + '」', missing.id ?? null);
    const answers = answersPayload(f.questions, this.answers);
    if (!Object.keys(answers).length) return this.fail('請至少回答 1 題', null);
    this.sending.set(true); this.error.set(''); this.errorId.set(null);
    this.http.post<{ thanks: string | null; reward: { name: string | null; points?: number | null } | null }>(this.url, { answers }).subscribe({
      next: (r) => {
        this.sending.set(false); this.done.set({ thanks: r.thanks, reward: r.reward });
        setTimeout(() => (this.host.nativeElement as HTMLElement).querySelector?.('.thanks')?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
      },
      error: (e: HttpErrorResponse) => {
        this.sending.set(false);
        if (e.status === 409) { this.form.set({ ...f, state: e.error?.code === 'SURVEY_EXPIRED' ? 'expired' : e.error?.code === 'SURVEY_CLOSED' ? 'closed' : 'answered' }); return; }
        if (e.status === 401) { this.form.set({ ...f, state: 'login' }); return; }
        this.fail(e.error?.message || '問卷送出失敗，請稍後再試', e.error?.questionId ?? null);
      },
    });
  }
  private fail(message: string, questionId: string | null) {
    this.error.set(message); this.errorId.set(questionId);
    if (questionId) setTimeout(() => (this.host.nativeElement as HTMLElement).querySelector?.('#q-' + questionId)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
  }
  /** 「name」、N 點, or both. */
  rewardText(r: { name: string | null; points?: number | null }) {
    return [r.name ? '「' + r.name + '」' : '', r.points ? (r.name ? '' : ' ') + r.points.toLocaleString('en-US') + ' 點' : ''].filter(Boolean).join('與 ');
  }
  /** Back to where the visitor came from; opened straight from a link (LINE, QR Code, e-mail), to the home page. */
  back() {
    const id = (history.state as { navigationId?: number } | null)?.navigationId ?? 1;
    if (id > 1) this.location.back();
    else void this.router.navigateByUrl('/');
  }
  /** Taipei calendar date. */
  date(iso: string | null) { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '/') : ''; }
}
