import { Component, signal } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../services/api';
import { AuthService } from '../services/auth';
import { Router } from '@angular/router';
import { normalizeEmail } from '../services/email-policy';
import { memberReturnUrl } from '../services/member-return-url';
import { validResetPassword } from '../shared/password-reset';

export function loginFailureMessage(error: unknown): string {
  const failure = error as { error?: { code?: unknown; message?: unknown } | null } | null;
  const body = failure?.error;
  if (body?.code === 'SYNTHETIC_EMAIL_REQUIRED')
    return '此本機測試只接受本次 WEB 帳號，請使用 Express 啟動輸出的 adminEmail 或 memberEmail。';
  if (body?.code === 'LOCAL_AUDIT_REVIEW_EXPIRED' || body?.code === 'LOCAL_SESSION_HALTED')
    return '本機測試已到期或停止，請保留目前結果並停止操作。';
  if (body?.code === 'READ_ONLY_SMOKE')
    return '目前是本機唯讀模式，尚未開放登入。';
  const message = body?.message;
  return typeof message === 'string' && message.trim() && message.length <= 200
    ? message.trim()
    : '登入未完成，請確認帳號、密碼與連線狀態。';
}

@Component({
  selector: 'app-login',
  imports: [RouterLink, FormsModule],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  private readonly dialog = dialogs;
  readonly emailChangedNotice =
    new URLSearchParams(location.search).get('reason') === 'email_changed';
  email = '';
  password = '';
  rememberMe = false;
  showPassword = false;
  /** 後台兩步驟驗證: shown after the password was right for an admin who turned it on. */
  otpStep = signal(false);
  otp = '';

  constructor(
    private api: ApiService,
    private auth: AuthService,
    private router: Router,
  ) {}

  login() {
    if (!validResetPassword(this.password)) {
      void this.dialog.alert('密碼須至少 8 碼、最多 72 UTF-8 bytes，不限制大小寫或特殊符號組合。');
      return;
    }
    const email = normalizeEmail(this.email);
    if (!email) { void this.dialog.alert('請輸入有效的 Email（最多 254 字元）'); return; }
    this.email = email;
    const otp = this.otpStep() ? this.otp.trim() : '';
    if (this.otpStep() && !otp) { void this.dialog.alert('請輸入驗證碼'); return; }
    this.api.login(this.email, this.password, this.rememberMe, otp || undefined).subscribe({
      next: () => {
        this.api.getMe().subscribe({
          next: (res: any) => {
            this.auth.setUser(res.user);

            // Only known member destinations; never interpret arbitrary return URLs.
            const returnUrl = memberReturnUrl(new URLSearchParams(window.location.search).get('returnUrl'));
            if (returnUrl) {
              this.router.navigateByUrl(returnUrl);
              return;
            }

            if (res.user.role === 'admin') {
              this.router.navigate(['/admin/overview']);
            } else {
              this.router.navigate(['/']);
            }
          },

          error: () => {
            void this.dialog.alert('無法取得使用者資料');
          },
        });
      },

      error: (err) => {
        if (err?.status === 401 && err?.error?.otpRequired) {
          const first = !this.otpStep();
          this.otpStep.set(true);
          this.otp = '';
          if (first) { setTimeout(() => document.getElementById('otp')?.focus()); return; }
        }
        void this.dialog.alert(loginFailureMessage(err));
      },
    });
  }
}
