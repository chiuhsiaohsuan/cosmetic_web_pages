import { ChangeDetectorRef, Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../services/api';
import { normalizeEmail } from '../services/email-policy';

@Component({
  selector: 'app-forgot-password',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './forgot-password.html',
  styleUrl: './forgot-password.css',
})
export class ForgotPassword {
  email = '';
  busy=false;accepted=false;unknown=false;message='';error='';
  private destroy=inject(DestroyRef);
  // The app runs without zone.js: redraw after the reply, or the button stays on 處理中….
  private cd=inject(ChangeDetectorRef);

  constructor(
    private api: ApiService
  ) {}

  sendResetEmail() {
    if(this.busy||this.accepted||this.unknown)return;this.error='';this.message='';
    const email = normalizeEmail(this.email);
    if (!email) {
      this.error='請輸入有效的 Email（最多 254 字元）';
      return;
    }
    this.email = email;
    this.busy=true;

    this.api.forgotPassword(this.email)
      .pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({
        next: (res: any) => {
          this.busy=false;
          if(res?.accepted!==true){this.unknown=true;this.cd.markForCheck();this.error='申請結果尚未確認，請先查收信箱，不要重複送出。';return;}
          this.accepted=true;this.message='申請已受理。若信箱符合資格，請檢查信箱及垃圾信件匣；這不代表郵件已送達。';
          this.cd.markForCheck();
        },
        error: (err) => {
          this.busy=false;this.unknown=err.status==null||err.status===0||err.status>=500;
          this.error=this.unknown?'申請結果尚未確認，請先查收信箱，不要重複送出。':err.error?.message||'申請未完成，請確認 Email。';
          this.cd.markForCheck();
        }
      });
  }
}
