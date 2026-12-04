import { ChangeDetectorRef, Component, DestroyRef, inject } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { validResetToken, validResetPassword } from '../shared/password-reset';

@Component({
  selector: 'app-reset-password',
  imports: [FormsModule],
  templateUrl: './reset-password.html',
  styleUrl: './reset-password.css'
})
export class ResetPasswordComponent {

  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private location=inject(Location);private destroy=inject(DestroyRef);private timer:ReturnType<typeof setTimeout>|null=null;
  // The app runs without zone.js: redraw after the reply, or the button stays on 處理中….
  private cd=inject(ChangeDetectorRef);
  busy=false;unknown=false;completed=false;

  token = '';

  newPassword = '';
  confirmPassword = '';

  message = '';
  errorMessage = '';

  constructor() {

    this.token =
      this.route.snapshot.queryParamMap.get('token') || '';

    const url=new URL(this.location.path(true)||'/reset-password','http://local.invalid');url.searchParams.delete('token');this.location.replaceState(url.pathname+url.search+url.hash);
    this.destroy.onDestroy(()=>{if(this.timer)clearTimeout(this.timer);this.token='';this.newPassword='';this.confirmPassword='';});
    if (!validResetToken(this.token)) {
      this.token='';
      this.errorMessage = '重設密碼連結無效';
    }

  }

  resetPassword() {
    if(this.busy||this.unknown||this.completed)return;this.errorMessage='';this.message='';
    if(!validResetToken(this.token)){this.errorMessage='重設密碼連結無效';return;}
    if(!validResetPassword(this.newPassword)){this.errorMessage='新密碼須至少 8 碼、最多 72 UTF-8 bytes，不限制大小寫或特殊符號組合。';return;}

    if (!this.newPassword || !this.confirmPassword) {
      this.errorMessage = '請輸入新密碼';
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      this.errorMessage = '兩次輸入的密碼不一致';
      return;
    }

    this.busy=true;this.http.post<any>(
      `${environment.apiUrl}/reset-password`,
      {
        token: this.token,
        newPassword: this.newPassword
      }
    ).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({

      next: (res) => {

        this.busy=false;this.newPassword='';this.confirmPassword='';
        if(res?.success!==true){this.unknown=true;this.cd.markForCheck();this.errorMessage='重設結果尚未確認，請停止送出並先核對登入狀態。';return;}
        this.completed=true;this.token='';this.message='密碼重設成功，請重新登入。';this.cd.markForCheck();

        this.timer=setTimeout(() => {
          this.router.navigate(['/login']);
        }, 2000);

      },

      error: (err) => {
        this.busy=false;this.newPassword='';this.confirmPassword='';this.unknown=err.status==null||err.status===0||err.status>=500||err.error?.outcome==='unknown';
        this.errorMessage =this.unknown?'重設結果尚未確認，請停止送出並先核對登入狀態。':err.error?.message || '重設密碼失敗';
        this.cd.markForCheck();

      }

    });

  }

}
