import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, HostListener, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { MemberApi, EmailChallenge } from './member-api';
import { normalizeEmail } from '../services/email-policy';
@Component({
  selector: 'app-email-change',
  imports: [FormsModule, DatePipe],
  styleUrl: './member.css',
  template: ` <section class="security-card" aria-labelledby="email-title">
    <h3 id="email-title">修改 Email</h3>
    <p>目前 Email：{{ currentEmail() }}</p>
    @if (!api.features.emailChange) {
      <p class="notice">Email 驗證服務尚未開放；填寫表單不會寄信或修改帳號。</p>
    }
    <form (ngSubmit)="start()">
      <fieldset [disabled]="busy() || unknown() || !!challenge()">
        <legend>重新確認身分與新信箱</legend>
        <label
          ><span class="field-label">新 Email<span class="req" aria-hidden="true">*</span></span><input
            type="email"
            name="newEmail"
            autocomplete="email"
            maxlength="254"
            [(ngModel)]="newEmail"
            required
        /></label>
        <label
          ><span class="field-label">目前密碼<span class="req" aria-hidden="true">*</span></span><input
            type="password"
            name="password"
            autocomplete="current-password"
            [(ngModel)]="password"
            required
        /></label>
        <button type="submit" class="action-center" [disabled]="!api.features.emailChange || busy() || unknown()">驗證密碼並寄送驗證碼</button>
      </fieldset>
    </form>
    @if (challenge(); as c) {
      <p>新 Email 驗證完成前，原信箱仍為登入帳號。</p>
      <p>
        驗證期限（台北）：{{ c.expiresAt | date: 'yyyy/MM/dd HH:mm:ss':'+0800' }}；可重送時間：{{
          c.resendAt | date: 'HH:mm:ss':'+0800'
        }}
      </p>
      <form (ngSubmit)="verify()">
        <label
          ><span class="field-label">八位數驗證碼<span class="req" aria-hidden="true">*</span></span><input
            name="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="8"
            pattern="[0-9]{8}"
            [(ngModel)]="code"
            required /></label
        ><button type="submit" [disabled]="busy() || unknown() || expired()">確認變更 Email</button>
      </form>
      <div class="actions">
        <button type="button" (click)="resend()" [disabled]="busy() || unknown() || resendWait()">
          重送驗證碼
        </button>
        <button type="button" (click)="reset()" [disabled]="busy() || unknown()">重新填寫</button>
      </div>
      @if (expired()) {
        <p role="alert">驗證碼已過期，請重新驗證密碼並申請。</p>
      }
    }
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
  </section>`,
})
export class EmailChange {
  private destroyRef = inject(DestroyRef);
  readonly api = inject(MemberApi);
  currentEmail = input('');
  changed = output<string>();
  sessionExpired = output<void>();
  newEmail = '';
  password = '';
  code = '';
  challenge = signal<EmailChallenge | null>(null);
  busy = signal(false);
  unknown=signal(false);
  error = signal('');
  message = signal('');
  now = signal(Date.now());
  private timer = setInterval(() => this.now.set(Date.now()), 1000);
  ngOnDestroy() {
    clearInterval(this.timer);
    this.password = '';
    this.code = '';
  }
  dirty() {
    return !!(this.newEmail || this.password || this.challenge());
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(e: BeforeUnloadEvent) {
    if (this.dirty() || this.busy()) e.preventDefault();
  }
  expired() {
    return !!this.challenge() && this.now() >= Date.parse(this.challenge()!.expiresAt);
  }
  resendWait() {
    return (
      !this.challenge() || this.expired() || this.now() < Date.parse(this.challenge()!.resendAt)
    );
  }
  start() {
    if (this.busy() || this.unknown() || this.challenge()) return;
    this.error.set('');
    this.message.set('');
    if (
      !normalizeEmail(this.newEmail) ||
      this.newEmail.trim().toLowerCase() === this.currentEmail().toLowerCase() ||
      !this.password
    ) {
      this.error.set('請填寫不同且有效的新 Email 及目前密碼。');
      return;
    }
    this.busy.set(true);
    this.api
      .startEmail(normalizeEmail(this.newEmail)!, this.password)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (c) => {
          this.password = '';
          this.busy.set(false);
          this.accept(c);
        },
        error: (e) => {
          this.password = '';
          this.fail(e);
        },
      });
  }
  private accept(c: EmailChallenge) {
    if (
      !c || typeof c.challengeId !== 'string' || !c.challengeId ||
      typeof c.expiresAt !== 'string' || typeof c.resendAt !== 'string' ||
      !Number.isFinite(Date.parse(c.expiresAt)) ||
      !Number.isFinite(Date.parse(c.resendAt)) || !c.expiresAt.endsWith('Z') || !c.resendAt.endsWith('Z')
    ) {
      this.unknown.set(true);this.error.set('驗證回應無效，請停止送出並重新核對會員資料。');
      return;
    }
    this.challenge.set(c);
    if (c.deliveryStatus && c.deliveryStatus !== 'sent')
      this.error.set('驗證信寄送未確認，Email 尚未變更。請稍候明確重送新驗證碼，不會自動重寄。');
    this.now.set(Date.now());
    this.code = '';
  }
  resend() {
    if (this.busy() || this.unknown() || this.resendWait()) return;
    this.busy.set(true);
    this.error.set('');
    this.api
      .resendEmail(this.challenge()!.challengeId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (c) => {
          this.busy.set(false);
          this.accept(c);
          if (!this.unknown() && (!c.deliveryStatus || c.deliveryStatus === 'sent'))
            this.message.set('驗證碼已重新寄送，請使用最新驗證碼。');
        },
        error: (e) => this.fail(e),
      });
  }
  verify() {
    if (this.busy() || this.unknown() || this.expired() || !this.challenge()) return;
    if (!/^\d{8}$/.test(this.code)) {
      this.error.set('請輸入八位數驗證碼。');
      return;
    }
    this.busy.set(true);
    this.error.set('');
    this.api
      .verifyEmail(this.challenge()!.challengeId, this.code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          if (
            !r || r.verified !== true ||
            typeof r.email !== 'string' || !r.email ||
            r.email.toLowerCase() !== this.newEmail.trim().toLowerCase()
          ) {
            this.unknown.set(true);this.error.set('尚未確認變更成功，請停止送出並重新讀取會員資料。');
            return;
          }
          this.changed.emit(r.email);
          this.reset();
          this.message.set('新 Email 驗證完成，帳號已更新。');
          if (r.sessionInvalidated) this.sessionExpired.emit();
        },
        error: (e) => this.fail(e),
      });
  }
  reset() {
    if (this.busy() || this.unknown()) return;
    this.challenge.set(null);
    this.newEmail = '';
    this.password = '';
    this.code = '';
    this.error.set('');
    this.message.set('');
  }
  private fail(e: { status?: number; error?: { code?: string;outcome?:string } }) {
    this.busy.set(false);
    this.code = '';
    this.message.set('');
    const unavailable=['NOT_AVAILABLE','MEMBER_NOT_AVAILABLE','MEMBER_SCHEMA_UNAVAILABLE','MEMBER_KEYS_UNAVAILABLE','MEMBER_MAIL_UNAVAILABLE'].includes(e.error?.code||'');
    if(e.error?.outcome==='unknown'||e.status==null||e.status===0||e.status>=500&&!unavailable){this.unknown.set(true);this.error.set('Email 變更結果尚未確認，請停止送出並重新登入核對會員資料；不會自動重寄或重送。');return;}
    if(e.status===401){this.error.set('登入已失效，請重新登入後核對會員資料。');this.sessionExpired.emit();return;}
    this.error.set(
      e.status === 410
        ? '驗證碼已過期，請重新申請。'
        : e.status === 429
          ? '操作太頻繁，請稍後再試；伺服器限制仍適用。'
          : e.status === 409
            ? '新信箱無法使用，請重新填寫。'
            : e.status === 503
              ? 'Email 驗證服務尚未開放。'
              : '驗證未完成，請檢查密碼或驗證碼；結果不明時先重新讀取會員資料。',
    );
    if (e.status === 410)
      this.challenge.update((c) => (c ? { ...c, expiresAt: new Date(0).toISOString() } : null));
  }
}
