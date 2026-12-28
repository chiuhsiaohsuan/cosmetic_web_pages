import { LoginHistory } from '../shared/login-history';
import { MemberPageHeader } from './member-page-header';
import { dialogs } from '../shared/dialog';
import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, HostListener, ViewChild, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { AuthService } from '../services/auth';
import { LineBinding } from './line-binding';
import { AddressBook } from './address-book';
import { EmailChange } from './email-change';
import { MemberApi } from './member-api';
import { phoneValid } from './address-fields';
import { Router } from '@angular/router';
@Component({
  selector: 'app-member',
  imports: [MemberPageHeader, FormsModule, LineBinding, AddressBook, EmailChange, LoginHistory],
  templateUrl: './member.html',
  styleUrl: './member.css',
})
export class Member {
  private readonly dialog = dialogs;
  private destroyRef = inject(DestroyRef);
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  readonly api = inject(MemberApi);
  private router = inject(Router);
  @ViewChild(AddressBook) addressBook?: AddressBook;
  @ViewChild(EmailChange) emailChange?: EmailChange;
  @ViewChild(LineBinding) lineBinding?: LineBinding;
  section = signal<'account' | 'security' | 'addresses' | 'line'>('account');
  user = signal({
    name: '',
    email: '',
    phone: '',
    birthday: '',
    oldPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  /** 顯示用會員號 (085), e.g. CY260001; empty until the profile is read (or before 085). */
  memberNo = signal('');
  loading = signal(true);
  loadError = signal('');
  profileBusy = signal(false);
  passwordBusy = signal(false);
  profileMessage = signal('');
  profileError = signal('');
  passwordMessage = signal('');
  passwordError = signal('');
  private initialProfile = '';
  private memberId?: number;
  private emailUpdated = false;
  ngOnInit() {
    const user = this.auth.getUser();
    if (!user) {
      this.loadError.set('請先登入會員。');
      this.loading.set(false);
      return;
    }
    this.memberId = user.id;
    this.user.update((u) => ({
      ...u,
      name: user.name || '',
      email: user.email || '',
      phone: user.phone || '',
    }));
    this.initialProfile = this.profileSnapshot();
    this.loading.set(false);
    if (this.api.features.profile) this.loadProfile();
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((loggedIn) => {
      if (!loggedIn) {
        this.user.set({
          name: '',
          email: '',
          phone: '',
          birthday: '',
          oldPassword: '',
          newPassword: '',
          confirmPassword: '',
        });
        this.initialProfile = this.profileSnapshot();
        this.loadError.set('登入已失效，請重新登入。');
        this.router.navigate(
          ['/login'],
          this.emailUpdated ? { queryParams: { reason: 'email_changed' } } : {},
        );
      }
    });
    if (
      ['linked', 'friendship_failed', 'failed'].includes(
        new URLSearchParams(location.search).get('line') || '',
      ) ||
      location.hash === '#line'
    )
      this.section.set('line');
    // #addresses, or ?section=addresses when the 綠界 store map sends the member back with a store.
    else if (location.hash === '#addresses' || new URLSearchParams(location.search).get('section') === 'addresses') this.section.set('addresses');
  }
  private profileSnapshot() {
    return JSON.stringify({ name: this.user().name, phone: this.user().phone, birthday: this.user().birthday });
  }
  /** 今天 (Taipei): the latest birthday that can be entered. */
  readonly today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  birthdayLoaded = signal(false);
  /** The birthday is kept only in the database: read it (with the stored name and phone) when the page opens. */
  private loadProfile() {
    const id = this.memberId;
    this.api
      .readProfile()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (p) => {
          if (this.auth.getUser()?.id !== id) return;
          const untouched = this.initialProfile === this.profileSnapshot();
          this.user.update((u) => ({ ...u, birthday: p.birthday ?? '', ...(untouched ? { name: p.name, phone: p.phone } : {}) }));
          if (untouched) this.initialProfile = this.profileSnapshot();
          this.memberNo.set(p.memberNo || '');
          this.birthdayLoaded.set(true);
        },
        error: () => this.birthdayLoaded.set(false),
      });
  }
  dirty() {
    return (
      this.initialProfile !== this.profileSnapshot() ||
      !!this.user().oldPassword ||
      !!this.user().newPassword ||
      !!this.user().confirmPassword ||
      !!this.emailChange?.dirty()
    );
  }
  async canLeave(): Promise<boolean> {
    if (!this.auth.getUser()) return true;
    if (
      this.profileBusy() ||
      this.passwordBusy() ||
      this.emailChange?.busy() ||
      this.lineBinding?.busy()
    )
      return false;
    if (this.addressBook && !(await this.addressBook.canLeave())) return false;
    return !this.dirty() || this.dialog.confirm('個人資料或帳號安全表單尚未完成，確定離開？', { okText: '離開', cancelText: '留在此頁' });
  }
  async select(section: 'account' | 'security' | 'addresses' | 'line') {
    if (this.section() === section) return;
    if (!(await this.canLeave())) return;
    this.section.set(section);
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(e: BeforeUnloadEvent) {
    if (this.dirty() || this.profileBusy() || this.passwordBusy()) e.preventDefault();
  }
  updateUser() {
    if (this.profileBusy()) return;
    this.profileError.set('');
    this.profileMessage.set('');
    const name = this.user().name.trim(),
      phone = this.user().phone.trim(),
      birthday = this.user().birthday;
    if (!name || name.length > 50 || !phoneValid(phone)) {
      this.profileError.set('請填寫 1～50 字姓名與有效的台灣電話。');
      return;
    }
    if (birthday && (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || birthday < '1900-01-01' || birthday > this.today)) {
      this.profileError.set('請填寫正確的生日。');
      return;
    }
    this.profileBusy.set(true);
    this.api
      // Send the birthday only once it was read, so a failed read never clears the stored one.
      .profile(name, phone, this.birthdayLoaded() ? birthday || null : undefined)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.profileBusy.set(false);
          if (this.auth.getUser()?.id !== this.memberId) return;
          this.user.update((u) => ({ ...u, name: r.name, phone: r.phone, ...(r.birthday !== undefined ? { birthday: r.birthday ?? '' } : {}) }));
          this.auth.setUser({ ...this.auth.getUser(), name: r.name, phone: r.phone });
          this.initialProfile = this.profileSnapshot();
          this.profileMessage.set('基本資料已由伺服器儲存。');
        },
        error: () => {
          this.profileBusy.set(false);
          this.profileError.set('基本資料尚未儲存。新版 API 未開放或回應失敗，請稍後再試。');
        },
      });
  }
  emailChanged(email: string) {
    if (this.auth.getUser()?.id !== this.memberId) return;
    this.user.update((u) => ({ ...u, email }));
    this.auth.setUser({ ...this.auth.getUser(), email });
  }
  emailSessionExpired() {
    this.emailUpdated = true;
    this.auth.clearLoginState();
  }
  changePassword() {
    if (this.passwordBusy()) return;
    this.passwordError.set('');
    this.passwordMessage.set('');
    const { oldPassword, newPassword, confirmPassword } = this.user();
    if (
      !oldPassword ||
      newPassword.length < 8 ||
      newPassword.length > 72 ||
      newPassword !== confirmPassword ||
      oldPassword === newPassword
    ) {
      this.passwordError.set('請輸入目前密碼及 8～72 字的新密碼，兩次新密碼須一致且與原密碼不同。');
      return;
    }
    this.passwordBusy.set(true);
    this.http
      .put(
        environment.apiUrl + '/user/password',
        { oldPassword, newPassword },
        { withCredentials: true },
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.passwordBusy.set(false);
          this.clearPasswords();
          this.passwordMessage.set('密碼已修改。');
        },
        error: () => {
          this.passwordBusy.set(false);
          this.clearPasswords();
          this.passwordError.set('密碼未確認修改成功，請確認目前密碼；結果不明時請先重新登入。');
        },
      });
  }
  private clearPasswords() {
    this.user.update((u) => ({ ...u, oldPassword: '', newPassword: '', confirmPassword: '' }));
  }
  ngOnDestroy() {
    this.clearPasswords();
  }
}
