import { Component, ElementRef, OnDestroy, inject, signal } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../services/api';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { normalizeEmail } from '../services/email-policy';
import { validResetPassword } from '../shared/password-reset';
import { focusFirstInvalid } from '../shared/form-guard';
import { SIGNUP_SOURCES, SignupSource } from '../shared/signup-sources';

type Field = 'name' | 'birthday' | 'email' | 'code' | 'phone' | 'occupation' | 'signupSource' | 'password' | 'confirmPassword' | 'terms';
const CODE_PATTERN = /^\d{6}$/;
const PHONE_PATTERN = /^09\d{8}$/;
const RESEND_SECONDS = 60;
const REFERRAL = /^[2-9A-HJKMNP-Z]{8}$/;
const REFERRAL_KEY = 'referral-code';
const REFERRAL_DAYS = 30;
/** The referral code of the shared link (saved), or one saved from an earlier visit within REFERRAL_DAYS. */
export function readReferral(fromLink: string | null): string {
  const code = (fromLink ?? '').trim().toUpperCase();
  try {
    if (REFERRAL.test(code)) { localStorage.setItem(REFERRAL_KEY, JSON.stringify({ code, at: Date.now() })); return code; }
    const saved = JSON.parse(localStorage.getItem(REFERRAL_KEY) || 'null');
    if (saved && REFERRAL.test(saved.code) && Date.now() - saved.at < REFERRAL_DAYS * 86400e3) return saved.code;
  } catch { /* storage off */ }
  return REFERRAL.test(code) ? code : '';
}

/**
 * Member sign-up. Required: 姓名、電子郵件（含驗證碼）、得知管道（其他 needs a note）、密碼、確認密碼、同意會員權益與條款及隱私權政策.
 * Optional: 出生年月日、手機、職業.
 * Every field shows its own message; a failed submit (here or from the server) jumps to the first field to fix.
 * The e-mail code is checked automatically once six digits are typed (no separate button to forget).
 */
@Component({
  selector: 'app-register',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './register.html',
  styleUrl: './register.css',
})
export class Register implements OnDestroy {
  private readonly dialog = dialogs;
  private api = inject(ApiService);
  private router = inject(Router);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);

  name = '';
  birthday = '';
  email = '';
  verificationCode = '';
  password = '';
  phone = '';
  confirmPassword = '';
  /** 註冊問卷 (086): 職業 optional; 得知管道 required, 其他 with a short note. */
  occupation = '';
  signupSource: SignupSource | '' = '';
  signupSourceNote = '';
  readonly sources = SIGNUP_SOURCES;
  /** 我已閱讀並同意《會員權益與條款》及《隱私權政策》(083): required; the server records when and which version. */
  acceptTerms = false;
  /** 推薦好友 (075): from the shared link (?ref=), kept for 30 days in case the visitor signs up later; editable. */
  referralCode = readReferral(inject(ActivatedRoute).snapshot.queryParamMap.get('ref'));

  readonly today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  readonly errors = signal<Partial<Record<Field, string>>>({});
  /** idle → sent (code mailed) → verifying → verified */
  readonly codeState = signal<'idle' | 'sending' | 'sent' | 'verifying' | 'verified'>('idle');
  readonly codeSentTo = signal('');
  readonly resendIn = signal(0);
  readonly submitting = signal(false);
  readonly formError = signal('');
  private verifiedEmail = '';
  private timer: ReturnType<typeof setInterval> | null = null;

  get emailVerified() { return this.codeState() === 'verified' && this.verifiedEmail === normalizeEmail(this.email); }

  ngOnDestroy() { if (this.timer) clearInterval(this.timer); }

  error(field: Field) { return this.errors()[field] ?? ''; }
  private setError(field: Field, message: string) { this.errors.update((e) => ({ ...e, [field]: message })); }
  clearError(field: Field) {
    if (!this.errors()[field]) return;
    this.errors.update((e) => { const next = { ...e }; delete next[field]; return next; });
  }

  // ---------- per-field rules ----------
  private check(field: Field): string {
    switch (field) {
      case 'name': {
        const v = this.name.trim();
        if (!v) return '請輸入姓名';
        return v.length > 100 ? '姓名最多 100 字' : '';
      }
      case 'birthday':
        if (!this.birthday) return '';
        return !/^\d{4}-\d{2}-\d{2}$/.test(this.birthday) || this.birthday > this.today || this.birthday < '1900-01-01'
          ? '請選擇正確的出生日期' : '';
      case 'email':
        if (!this.email.trim()) return '請輸入電子郵件';
        return normalizeEmail(this.email) ? '' : '電子郵件格式不正確，例如 name@example.com';
      case 'code':
        if (this.emailVerified) return '';
        if (this.codeState() === 'idle' || this.codeState() === 'sending') return '請先按「發送驗證碼」，再輸入信中的 6 位數驗證碼';
        if (!this.verificationCode.trim()) return '請輸入信中的 6 位數驗證碼';
        return CODE_PATTERN.test(this.verificationCode.trim()) ? '' : '驗證碼為 6 位數字';
      case 'phone': {
        const v = this.phone.replace(/[\s-]/g, '');
        return !v || PHONE_PATTERN.test(v) ? '' : '請輸入 09 開頭的 10 碼手機號碼，例如 0912345678';
      }
      case 'occupation':
        return this.occupation.trim().length > 50 ? '職業最多 50 字' : '';
      case 'signupSource':
        if (!this.signupSource) return '請選擇得知管道';
        if (this.signupSource !== 'other') return '';
        if (!this.signupSourceNote.trim()) return '請填寫其他得知管道';
        return this.signupSourceNote.trim().length > 50 ? '其他得知管道最多 50 字' : '';
      case 'password':
        if (!this.password) return '請輸入密碼';
        return validResetPassword(this.password) ? '' : '密碼須至少 8 碼（最多 72 bytes）';
      case 'confirmPassword':
        if (!this.confirmPassword) return '請再次輸入密碼';
        return this.confirmPassword === this.password ? '' : '兩次輸入的密碼不一致';
      case 'terms':
        return this.acceptTerms ? '' : '請閱讀並勾選同意會員權益與條款及隱私權政策';
    }
  }
  /** On leaving a field: show its message only if something was typed (empty fields wait for the submit). */
  blur(field: Field) {
    const value = { name: this.name, birthday: this.birthday, email: this.email, code: this.verificationCode,
      phone: this.phone, occupation: this.occupation, signupSource: '', password: this.password, confirmPassword: this.confirmPassword, terms: '' }[field];
    if (!value) return;
    const message = this.check(field);
    if (message) this.setError(field, message); else this.clearError(field);
  }

  /** Typing in (or clicking) the 其他 box picks 其他. */
  pickOther() {
    if (this.signupSource !== 'other') this.signupSource = 'other';
    this.clearError('signupSource');
  }

  // ---------- e-mail code ----------
  emailChanged() {
    this.clearError('email');
    if (this.codeState() !== 'idle' && normalizeEmail(this.email) !== this.codeSentTo()) {
      // A different address needs a new code.
      this.codeState.set('idle');
      this.verificationCode = '';
      this.verifiedEmail = '';
    }
  }
  sendVerificationCode() {
    const message = this.check('email');
    if (message) { this.setError('email', message); void focusFirstInvalid(this.host.nativeElement); return; }
    const email = normalizeEmail(this.email)!;
    this.email = email;
    this.codeState.set('sending');
    this.clearError('code');
    this.api.sendVerificationCode(email).subscribe({
      next: () => {
        this.codeSentTo.set(email);
        this.codeState.set('sent');
        this.startResendTimer();
        setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('#verificationCode')?.focus());
      },
      error: (err) => {
        this.codeState.set('idle');
        this.setError('email', err?.error?.message || '驗證碼寄送失敗，請確認電子郵件後再試一次');
        void focusFirstInvalid(this.host.nativeElement);
      },
    });
  }
  private startResendTimer() {
    if (this.timer) clearInterval(this.timer);
    this.resendIn.set(RESEND_SECONDS);
    this.timer = setInterval(() => {
      this.resendIn.update((s) => s - 1);
      if (this.resendIn() <= 0 && this.timer) { clearInterval(this.timer); this.timer = null; }
    }, 1000);
  }
  /** Typing the sixth digit checks the code right away. */
  codeChanged() {
    this.clearError('code');
    this.verificationCode = this.verificationCode.replace(/\D/g, '').slice(0, 6);
    if (CODE_PATTERN.test(this.verificationCode) && this.codeState() === 'sent') void this.verifyEmail();
  }
  verifyEmail(): Promise<boolean> {
    const email = this.codeSentTo();
    this.codeState.set('verifying');
    return new Promise((resolve) => {
      this.api.verifyEmail(email, this.verificationCode).subscribe({
        next: () => { this.verifiedEmail = email; this.codeState.set('verified'); this.clearError('code'); resolve(true); },
        error: (err) => {
          this.codeState.set('sent');
          this.setError('code', err?.error?.message || '驗證碼錯誤或已過期，請重新確認');
          resolve(false);
        },
      });
    });
  }

  // ---------- submit ----------
  async register() {
    if (this.submitting() || this.codeState() === 'verifying') return;
    this.formError.set('');
    const fields: Field[] = ['name', 'birthday', 'email', 'code', 'phone', 'occupation', 'signupSource', 'password', 'confirmPassword', 'terms'];
    const found: Partial<Record<Field, string>> = {};
    for (const f of fields) { const m = this.check(f); if (m) found[f] = m; }
    this.errors.set(found);
    if (Object.keys(found).length) { void focusFirstInvalid(this.host.nativeElement); return; }

    // A complete code that was never checked (e.g. pasted then submitted at once) is checked now.
    if (!this.emailVerified) {
      if (!(await this.verifyEmail())) { void focusFirstInvalid(this.host.nativeElement); return; }
    }

    this.submitting.set(true);
    const referral = this.referralCode.trim().toUpperCase();
    this.api.register(this.name.trim(), this.birthday, this.password, this.phone.replace(/[\s-]/g, ''), normalizeEmail(this.email)!, REFERRAL.test(referral) ? referral : undefined, this.acceptTerms,
      { occupation: this.occupation.trim(), signupSource: this.signupSource, signupSourceNote: this.signupSource === 'other' ? this.signupSourceNote.trim() : '' })
      .subscribe({
        next: () => {
          this.submitting.set(false);
          try { localStorage.removeItem(REFERRAL_KEY); } catch { /* storage off */ }
          void this.dialog.alert('註冊成功，請使用電子郵件與密碼登入');
          this.router.navigate(['/login']);
        },
        error: (err) => {
          this.submitting.set(false);
          const message: string = err?.error?.message || '註冊暫時無法完成，請稍後再試';
          const field = this.fieldForServerError(err?.error?.field, message, err?.status);
          if (field) {
            if (field === 'code') { this.codeState.set(this.codeSentTo() ? 'sent' : 'idle'); this.verifiedEmail = ''; }
            this.setError(field, message);
            void focusFirstInvalid(this.host.nativeElement);
          } else {
            this.formError.set(message);
          }
        },
      });
  }
  private fieldForServerError(field: unknown, message: string, status: number): Field | null {
    if (field === 'acceptTerms') return 'terms';
    if (field === 'signupSourceNote') return 'signupSource';
    if (typeof field === 'string' && ['name', 'birthday', 'phone', 'occupation', 'signupSource', 'email', 'password'].includes(field)) return field as Field;
    if (message.includes('驗證')) return 'code';
    if (status === 409 || message.includes('信箱') || message.includes('Email')) return 'email';
    if (message.includes('密碼')) return 'password';
    return null;
  }
}
