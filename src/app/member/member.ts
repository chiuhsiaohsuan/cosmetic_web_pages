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
  imports: [MemberPageHeader, FormsModule, LineBinding, AddressBook, EmailChange],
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
    oldPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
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
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((loggedIn) => {
      if (!loggedIn) {
        this.user.set({
          name: '',
          email: '',
          phone: '',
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
    else if (location.hash === '#addresses') this.section.set('addresses');
  }
  private profileSnapshot() {
    return JSON.stringify({ name: this.user().name, phone: this.user().phone });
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
      phone = this.user().phone.trim();
    if (!name || name.length > 50 || !phoneValid(phone)) {
      this.profileError.set('請填寫 1～50 字姓名與有效的台灣電話。');
      return;
    }
    this.profileBusy.set(true);
    this.api
      .profile(name, phone)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.profileBusy.set(false);
          if (this.auth.getUser()?.id !== this.memberId) return;
          this.user.update((u) => ({ ...u, name: r.name, phone: r.phone }));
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
