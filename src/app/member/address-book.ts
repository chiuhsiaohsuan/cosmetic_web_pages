import { DestroyRef } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, HostListener, inject, signal } from '@angular/core';
import { MemberApi, RecipientAddress } from './member-api';
import { AuthService } from '../services/auth';
import { AddressFields, addressErrors, emptyAddress, fullAddress } from './address-fields';
@Component({
  selector: 'app-address-book',
  imports: [AddressFields],
  template: ` <h2>常用收件地址</h2>
    @if (!api.features.addresses) {
      <p class="notice" role="status">
        地址簿尚未開放永久儲存。您可以填寫與檢查地址，資料只保留在此編輯畫面。
      </p>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    <div class="cards">
      @for (a of addresses(); track a.id) {
        <article>
          <h3>
            {{ a.recipientName }}
            @if (a.isDefault) {
              <span>預設地址</span>
            }
          </h3>
          <p>{{ a.phone }}</p>
          <p>{{ format(a) }}</p>
          <div class="actions">
            <button type="button" (click)="edit(a)" [disabled]="busy()" [attr.aria-label]="'編輯 ' + a.recipientName + ' 的地址'">編輯</button>
            <button type="button" (click)="makeDefault(a)" [disabled]="busy() || a.isDefault">
              {{ a.isDefault ? '目前預設' : '設為預設' }}
            </button>
            <button type="button" (click)="remove(a)" [disabled]="busy()" [attr.aria-label]="'刪除 ' + a.recipientName + ' 的地址'">刪除</button>
          </div>
        </article>
      }
    </div>
    @if (!draft()) {
      <button type="button" class="action-center" (click)="edit()" [disabled]="busy() || addresses().length >= 10">
        新增地址
      </button>
    }
    @if (draft(); as d) {
      <section aria-label="地址編輯面板" class="editor">
        <div class="editor-head">
          <h3>{{ d.id ? '編輯地址' : '新增地址' }}</h3>
          @if (memberContact()) {
            <button type="button" class="same-as-member" (click)="useMemberContact()" [disabled]="busy()">同會員資料</button>
          }
        </div>
        <app-address-fields [value]="d" (valueChange)="draft.set($event)" />
        <p role="status">{{ dirty() ? '地址有未儲存的變更。' : '此地址可獨立編輯與儲存。' }}</p>
        <div class="actions">
        <button
          type="button"
          (click)="save()"
          [disabled]="busy() || !!pendingRequest() || !api.features.addresses"
        >
          {{ busy() ? '處理中…' : '儲存此地址' }}
        </button>
        @if (pendingRequest()) {
          <button type="button" (click)="resolveSave()" [disabled]="busy()">
            查詢上次儲存結果
          </button>
        }
        @if (!api.features.addresses) {
          <button type="button" (click)="validate()">檢查地址格式（不儲存）</button>
        }
        <button type="button" (click)="cancel()" [disabled]="busy()">取消編輯</button>
        </div>
      </section>
    }`,
  styleUrl: './member.css',
})
export class AddressBook {
  private readonly dialog = dialogs;
  private destroyRef = inject(DestroyRef);
  readonly api = inject(MemberApi);
  addresses = signal<RecipientAddress[]>([]);
  draft = signal<RecipientAddress | null>(null);
  busy = signal(false);
  error = signal('');
  message = signal('');
  private initial = '';
  private createKey = crypto.randomUUID();
  pendingRequest = signal<string | null>(null);
  format = fullAddress;
  private auth = inject(AuthService);
  /** The member's own name and phone from 會員資料. */
  memberContact(): { name: string; phone: string } | null {
    const u = this.auth.getUser();
    const name = String(u?.name ?? '').trim(), phone = String(u?.phone ?? '').trim();
    return name || phone ? { name, phone } : null;
  }
  /** 同會員資料: fill the recipient name and phone from the member profile. */
  useMemberContact() {
    const me = this.memberContact(), d = this.draft();
    if (me && d) this.draft.set({ ...d, recipientName: me.name, phone: me.phone });
  }
  ngOnInit() {
    if (this.api.features.addresses) this.load();
  }
  load() {
    this.api
      .addresses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => this.addresses.set(r),
        error: () => this.error.set('地址讀取失敗，請重新開啟頁面；未載入不代表沒有地址。'),
      });
  }
  dirty() {
    return !!this.draft() && JSON.stringify(this.draft()) !== this.initial;
  }
  async canLeave(): Promise<boolean> {
    if (this.pendingRequest()) {
      this.error.set('請先查詢上次儲存結果，不會再次新增地址。');
      return false;
    }
    return !this.busy() && (!this.dirty() || this.dialog.confirm('地址尚未儲存，確定離開編輯？', { okText: '離開', cancelText: '繼續編輯' }));
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(event: BeforeUnloadEvent) {
    if (this.dirty() || this.busy()) event.preventDefault();
  }
  async edit(a?: RecipientAddress) {
    if (!(await this.canLeave())) return;
    this.error.set('');
    this.message.set('');
    if (this.pendingRequest()) {
      this.error.set('請先查詢上次儲存結果。');
      return;
    }
    this.createKey = crypto.randomUUID();
    this.draft.set(a ? { ...a } : emptyAddress());
    this.initial = JSON.stringify(this.draft());
  }
  async cancel() {
    if (this.pendingRequest()) {
      this.error.set('請先查詢上次儲存結果。');
      return;
    }
    if (await this.canLeave()) this.draft.set(null);
  }
  validate() {
    const errors = addressErrors(this.draft()!);
    this.error.set(errors.join(' '));
    if (!errors.length) this.message.set('地址格式檢查通過，尚未儲存。');
    return !errors.length;
  }
  save() {
    if (this.busy() || this.pendingRequest() || !this.draft() || !this.validate()) return;
    this.busy.set(true);
    this.message.set('');
    this.api
      .saveAddress(this.draft()!, this.createKey)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.draft.set(null);
          this.message.set('地址已由伺服器儲存。');
          this.load();
        },
        error: (e) => {
          if (!this.draft()?.id && (!e.status || e.status >= 500))
            this.pendingRequest.set(this.createKey);
          this.failed(e);
        },
      });
  }
  resolveSave() {
    const key = this.pendingRequest();
    if (!key || this.busy()) return;
    this.busy.set(true);
    this.api
      .addressRequest(key)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          this.pendingRequest.set(null);
          this.error.set('');
          if (r.status === 'committed') {
            this.draft.set(null);
            this.message.set('已確認上次地址儲存結果。');
            this.load();
          } else
            this.message.set('尚無已提交紀錄。您可明確再次確認，仍使用同一請求碼，不會自動新增。');
        },
        error: (e) => this.failed(e),
      });
  }
  async makeDefault(a: RecipientAddress) {
    if (this.busy() || !(await this.canLeave())) return;
    this.busy.set(true);
    this.api
      .setDefault(a)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.draft.set(null);
          this.load();
        },
        error: (e) => this.failed(e),
      });
  }
  async remove(a: RecipientAddress) {
    if (this.busy() || !(await this.canLeave()) || !(await this.dialog.confirm('確定刪除此地址？既有訂單收件資料不受影響。', { okText: '刪除', danger: true })))
      return;
    this.busy.set(true);
    this.api
      .deleteAddress(a)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.draft.set(null);
          this.load();
        },
        error: (e) => this.failed(e),
      });
  }
  private failed(e: { status: number }) {
    this.busy.set(false);
    this.error.set(
      e.status === 409
        ? '地址版本已變更，請重新開啟頁面核對，不會自動覆寫。'
        : '操作未確認成功。請先重新讀取地址，不會自動重試。',
    );
  }
}
