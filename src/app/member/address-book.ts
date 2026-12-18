import { DestroyRef } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, HostListener, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MemberApi, RecipientAddress, StoreAddress } from './member-api';
import { AuthService } from '../services/auth';
import { AddressFields, addressErrors, emptyAddress, fullAddress } from './address-fields';
import { environment } from '../../enviroments/enviroment';
import { STORE_SERVICES, decodePickedStore, logisticsNameOk, logisticsPhoneOk, mapUrl } from '../catalog/ecpay-store';

type StoreService = StoreAddress['service'];
/** The chain names shown on a saved store (the shop's own method label is used when picking the chain). */
export const CHAIN: Record<StoreService, string> = { UNIMARTC2C: '7-ELEVEN', FAMIC2C: '全家', HILIFEC2C: '萊爾富' };
const DRAFT_KEY = 'member-store-draft';
const DRAFT_AGE_MS = 30 * 60 * 1000;
const emptyStore = (service: StoreService): StoreAddress => ({ recipientName: '', phone: '', service, storeId: '', storeName: '', storeAddress: '' });

@Component({
  selector: 'app-address-book',
  imports: [AddressFields, FormsModule],
  template: `<div class="book-head">
      <h2>常用收件地址</h2>
      <div class="head-actions">
        @if (chains().length) {
          <button type="button" class="member-plain outline" (click)="editStore()" [disabled]="busy() || storeAddresses().length >= 10">＋ 新增超商地址</button>
        }
        <button type="button" class="member-button-primary" (click)="edit()" [disabled]="busy() || addresses().length >= 10">＋ 新增地址</button>
      </div>
    </div>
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
    }
    @if (storeDraft(); as s) {
      <section aria-label="超商門市編輯面板" class="editor">
        <div class="editor-head">
          <h3>{{ s.id ? '編輯超商地址' : '新增超商地址' }}</h3>
          @if (memberContact()) {
            <button type="button" class="same-as-member" (click)="useMemberContactForStore()" [disabled]="busy()">同會員資料</button>
          }
        </div>
        <div class="store-form">
          <label><span class="field-label">取件人姓名<span class="req" aria-hidden="true">*</span></span>
            <input name="storeRecipient" [ngModel]="s.recipientName" (ngModelChange)="setStore('recipientName', $event)" maxlength="50" autocomplete="name" required />
          </label>
          <label><span class="field-label">手機<span class="req" aria-hidden="true">*</span></span>
            <input name="storePhone" [ngModel]="s.phone" (ngModelChange)="setStore('phone', $event)" inputmode="tel" autocomplete="tel" required />
          </label>
          @if (!s.storeId) {
            <fieldset class="chain-pick">
              <legend>超商</legend>
              @for (c of chains(); track c.service) {
                <label class="chain"><input type="radio" name="storeChain" [value]="c.service" [ngModel]="s.service" (ngModelChange)="setStore('service', $event)" />{{ c.label }}</label>
              }
            </fieldset>
          }
          <div class="picked-store" [class.empty]="!s.storeId">
            @if (s.storeId) {
              <div>
              <p class="picked-name"><strong>{{ chainName(s.service) }} {{ s.storeName }}</strong><span class="picked-id">（門市 {{ s.storeId }}）</span></p>
              @if (s.storeAddress) { <p class="picked-address">{{ s.storeAddress }}</p> }
              </div>
            } @else {
              <p class="picked-name">尚未選擇門市</p>
            }
            <button type="button" class="member-plain outline" (click)="pickStore()" [disabled]="busy() || !canPick()">{{ s.storeId ? '重新選擇門市' : '選擇門市' }}</button>
          </div>
          @if (storeHint(); as h) { <p class="error" role="alert">{{ h }}</p> }
        </div>
        <div class="actions">
          <button type="button" (click)="saveStore()" [disabled]="busy() || !api.features.addresses">{{ busy() ? '處理中…' : '儲存超商地址' }}</button>
          <button type="button" (click)="cancelStore()" [disabled]="busy()">取消編輯</button>
        </div>
      </section>
    }
    <section class="book-group" aria-labelledby="home-addresses-title">
      <h3 id="home-addresses-title">宅配地址</h3>
      @for (a of addresses(); track a.id) {
        <div class="book-row">
          <div class="who">
            <p class="name-line"><strong>{{ a.recipientName }}</strong><span class="phone">{{ a.phone }}</span></p>
            <p class="place">{{ format(a) }}</p>
            @if (a.isDefault) { <span class="default-tag">預設</span> }
          </div>
          <div class="ops">
            <div class="links">
              <button type="button" class="member-plain link" (click)="edit(a)" [disabled]="busy()" [attr.aria-label]="'編輯 ' + a.recipientName + ' 的地址'">編輯</button>
              @if (!a.isDefault) {
                <span class="bar" aria-hidden="true"></span>
                <button type="button" class="member-plain link" (click)="remove(a)" [disabled]="busy()" [attr.aria-label]="'刪除 ' + a.recipientName + ' 的地址'">刪除</button>
              }
            </div>
            @if (!a.isDefault) {
              <button type="button" class="member-plain outline small" (click)="makeDefault(a)" [disabled]="busy()">設定為預設</button>
            }
          </div>
        </div>
      } @empty {
        <p class="none">尚未儲存宅配地址。</p>
      }
    </section>
    @if (chains().length || storeAddresses().length) {
      <section class="book-group" aria-labelledby="store-addresses-title">
        <h3 id="store-addresses-title">超商取貨地址</h3>
        @for (s of storeAddresses(); track s.id) {
          <div class="book-row">
            <div class="who">
              <p class="name-line"><strong>{{ s.recipientName }}</strong><span class="phone">{{ s.phone }}</span></p>
              <p class="store-line">{{ chainName(s.service) }} {{ s.storeName }}</p>
              @if (s.storeAddress) { <p class="place">{{ s.storeAddress }}</p> }
            </div>
            <div class="ops">
              <div class="links">
                <button type="button" class="member-plain link" (click)="editStore(s)" [disabled]="busy()" [attr.aria-label]="'編輯 ' + s.storeName + ' 的取貨資料'">編輯</button>
                <span class="bar" aria-hidden="true"></span>
                <button type="button" class="member-plain link" (click)="removeStore(s)" [disabled]="busy()" [attr.aria-label]="'刪除 ' + s.storeName">刪除</button>
              </div>
            </div>
          </div>
        } @empty {
          <p class="none">尚未儲存超商取貨地址。</p>
        }
      </section>
    }`,
  styleUrl: './member.css',
  styles: `
    .book-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
    .book-head h2 { margin: 0; }
    .head-actions { display: flex; gap: 10px; flex-wrap: wrap; }
    .head-actions button { margin: 0; }
    .outline { min-height: 46px; padding: 10px 18px; border: 1px solid #b5c0b1; border-radius: 9px; background: #fff; color: #304b3b; cursor: pointer; }
    .outline:hover:not(:disabled) { background: #f1f4ee; }
    .outline.small { min-height: 36px; padding: 4px 14px; font-size: 14px; border-radius: 7px; }
    .outline:disabled, .link:disabled { opacity: .55; cursor: not-allowed; }
    .book-group { padding: 8px 24px; }
    .book-group > h3 { margin: 14px 0 4px; }
    .book-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 16px 0; border-bottom: 1px solid #e3e8df; }
    .book-row:last-child { border-bottom: 0; }
    .who { min-width: 0; }
    .who p { margin: 0; }
    .name-line { display: flex; align-items: center; flex-wrap: wrap; }
    .name-line strong { font-weight: 500; font-size: 16px; }
    .name-line .phone { margin-left: 10px; padding-left: 10px; border-left: 1px solid #c9d1c5; color: #5d6b60; }
    .store-line { font-weight: 600; margin-top: 4px !important; }
    .place { color: #5d6b60; font-size: 14px; margin-top: 4px !important; }
    .default-tag { display: inline-block; margin-top: 6px; padding: 0 6px; border: 1px solid #8b3d35; border-radius: 3px; background: transparent; color: #8b3d35; font-size: 12px; line-height: 1.6; }
    .ops { display: grid; justify-items: end; gap: 8px; flex-shrink: 0; }
    .ops button { margin: 0; }
    .links { display: flex; align-items: center; }
    .link { min-height: 32px; padding: 0 6px; border: 0; background: transparent; color: #405e48; cursor: pointer; text-decoration: underline; text-underline-offset: 4px; }
    .bar { width: 1px; height: 14px; background: #c9d1c5; margin: 0 4px; }
    .none { color: #5d6b60; margin: 8px 0 12px; }
    .store-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 20px; }
    .store-form > .chain-pick, .store-form > .picked-store, .store-form > p { grid-column: 1 / -1; }
    .chain-pick { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 8px 0; }
    .chain-pick legend { font-size: 14px; padding: 0 0 6px; }
    .chain { display: flex; align-items: center; gap: 8px; margin: 0; }
    .chain input { width: auto; min-height: 0; }
    .picked-store { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin: 8px 0; padding: 12px 14px; border: 1px solid #dce2d8; border-radius: 10px; background: #fff; }
    .picked-store.empty { border-style: dashed; }
    .picked-store p { margin: 0; }
    .picked-id { color: #5d6b60; font-size: 13px; }
    .picked-address { color: #5d6b60; font-size: 14px; }
    @media (max-width: 600px) {
      .book-group { padding: 4px 16px; }
      .book-row { flex-direction: column; gap: 8px; }
      .ops { justify-items: start; }
      .store-form { grid-template-columns: minmax(0, 1fr); }
    }
  `,
})
export class AddressBook {
  private readonly dialog = dialogs;
  private destroyRef = inject(DestroyRef);
  readonly api = inject(MemberApi);
  private http = inject(HttpClient);
  private router = inject(Router);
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
  // ---------- 超商取貨地址 (schema 073) ----------
  storeAddresses = signal<StoreAddress[]>([]);
  storeDraft = signal<StoreAddress | null>(null);
  /** The store chains the shop delivers to through 綠界物流 (from its shipping methods), with the shop's labels. */
  chains = signal<{ service: StoreService; label: string }[]>([]);
  storeAttempted = false;
  private storeInitial = '';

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
    if (!this.api.features.addresses) return;
    this.load();
    this.loadStores();
    this.loadChains();
    this.backFromMap();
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
  loadStores() {
    this.api
      .storeAddresses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => this.storeAddresses.set(r),
        // Before schema 073 there is simply no store list; nothing to warn about.
        error: () => this.storeAddresses.set([]),
      });
  }
  private loadChains() {
    this.http
      .get<{ items: { label?: string; destination?: string; ecpay?: string }[] }>(environment.apiUrl + '/shipping-methods', { params: { channel: 'general' } })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          const seen = new Map<StoreService, string>();
          for (const o of r?.items ?? [])
            if (o?.destination === 'store' && STORE_SERVICES.includes(o.ecpay as StoreService) && !seen.has(o.ecpay as StoreService))
              seen.set(o.ecpay as StoreService, String(o.label || CHAIN[o.ecpay as StoreService]));
          this.chains.set([...seen].map(([service, label]) => ({ service, label })));
        },
        error: () => this.chains.set([]),
      });
  }
  dirty() {
    return (!!this.draft() && JSON.stringify(this.draft()) !== this.initial) || (!!this.storeDraft() && JSON.stringify(this.storeDraft()) !== this.storeInitial);
  }
  async canLeave(): Promise<boolean> {
    if (this.pendingRequest()) {
      this.error.set('請先查詢上次儲存結果，不會再次新增地址。');
      return false;
    }
    return !this.busy() && (!this.dirty() || this.dialog.confirm('地址尚未儲存，確定離開編輯？', { okText: '離開', cancelText: '繼續編輯' }));
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(event: BeforeUnloadEvent) {
    // Leaving for the store map keeps the form in sessionStorage; no warning for that.
    if (this.leavingForMap) return;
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
    this.storeDraft.set(null);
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

  // ---------- 超商取貨地址 ----------
  chainName(service: StoreService) { return CHAIN[service] ?? ''; }
  async editStore(s?: StoreAddress) {
    if (!(await this.canLeave())) return;
    this.error.set('');
    this.message.set('');
    this.draft.set(null);
    this.storeAttempted = false;
    const first = this.chains()[0]?.service ?? 'UNIMARTC2C';
    const me = this.memberContact();
    this.storeDraft.set(s ? { ...s } : { ...emptyStore(first), recipientName: me?.name ?? '', phone: me?.phone ?? '' });
    this.storeInitial = JSON.stringify(s ?? emptyStore(first));
  }
  setStore(field: 'recipientName' | 'phone' | 'service', value: string) {
    const s = this.storeDraft();
    if (s) this.storeDraft.set({ ...s, [field]: value } as StoreAddress);
  }
  useMemberContactForStore() {
    const me = this.memberContact(), s = this.storeDraft();
    if (me && s) this.storeDraft.set({ ...s, recipientName: me.name, phone: me.phone });
  }
  /** The map can open for the chain chosen (a saved store re-picks within its own chain). */
  canPick() { const s = this.storeDraft(); return !!s && STORE_SERVICES.includes(s.service); }
  storeHint(): string {
    const s = this.storeDraft();
    if (!s) return '';
    const msgs: string[] = [];
    if ((this.storeAttempted || s.recipientName.trim()) && !logisticsNameOk(s.recipientName)) msgs.push('姓名須為 2～5 個中文字或 4～10 個英文字母，不可含數字或符號');
    const digits = s.phone.replace(/[\s-]/g, '');
    if ((this.storeAttempted || digits.length >= 10 || (digits && !/^0?$|^09\d{0,7}$/.test(digits))) && !logisticsPhoneOk(s.phone)) msgs.push('手機須為 09 開頭的 10 碼');
    if (this.storeAttempted && !s.storeId) msgs.push('請按「選擇門市」從超商門市地圖選取門市');
    return msgs.length ? msgs.join('；') + '。' : '';
  }
  private leavingForMap = false;
  /** 選擇門市: keep the form, then open the 綠界 store map; it sends the member back to this page. */
  pickStore() {
    const s = this.storeDraft();
    if (!s || !this.canPick()) return;
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...s, at: Date.now() })); } catch { /* private mode: retype after */ }
    const mobile = typeof matchMedia === 'function' && matchMedia('(max-width: 768px)').matches;
    this.leavingForMap = true;
    this.leave(`${mapUrl(s.service, mobile)}&order=m`);
  }
  /** Leaves the site (a seam for tests). */
  leave(url: string) { location.assign(url); }
  /** Back from the store map (?cvs= or ?cvsError=1): reopen the form with the store on it. */
  private backFromMap() {
    const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
    if (!q.has('cvs') && !q.has('cvsError')) return;
    const store = decodePickedStore(q.get('cvs'));
    let saved: (StoreAddress & { at?: number }) | null = null;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      sessionStorage.removeItem(DRAFT_KEY);
      const d = raw ? JSON.parse(raw) : null;
      if (d && typeof d.at === 'number' && Date.now() - d.at <= DRAFT_AGE_MS) saved = d;
    } catch { saved = null; }
    void this.router.navigate([], { queryParams: { cvs: null, cvsError: null }, queryParamsHandling: 'merge', replaceUrl: true });
    const base: StoreAddress = saved
      ? { id: saved.id, version: saved.version, recipientName: String(saved.recipientName ?? ''), phone: String(saved.phone ?? ''), service: saved.service,
          storeId: String(saved.storeId ?? ''), storeName: String(saved.storeName ?? ''), storeAddress: String(saved.storeAddress ?? '') }
      : { ...emptyStore((store?.service ?? 'UNIMARTC2C') as StoreService), recipientName: this.memberContact()?.name ?? '', phone: this.memberContact()?.phone ?? '' };
    this.storeInitial = saved?.id ? JSON.stringify(base) : JSON.stringify(emptyStore(base.service));
    if (store) this.storeDraft.set({ ...base, service: store.service as StoreService, storeId: store.id, storeName: store.name, storeAddress: store.address });
    else {
      this.storeDraft.set(base);
      this.error.set('門市沒有選取成功，請再按一次「選擇門市」。');
    }
  }
  saveStore() {
    const s = this.storeDraft();
    if (!s || this.busy()) return;
    this.storeAttempted = true;
    if (this.storeHint()) return;
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    this.api
      .saveStoreAddress({ ...s, recipientName: s.recipientName.trim(), phone: s.phone.replace(/[\s-]/g, '') })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.storeDraft.set(null);
          this.message.set('超商取貨地址已儲存。');
          this.loadStores();
        },
        error: (e) => this.storeFailed(e),
      });
  }
  async cancelStore() {
    if (await this.canLeave()) this.storeDraft.set(null);
  }
  async removeStore(s: StoreAddress) {
    if (this.busy() || !(await this.canLeave()) || !(await this.dialog.confirm('確定刪除此超商取貨地址？既有訂單不受影響。', { okText: '刪除', danger: true })))
      return;
    this.busy.set(true);
    this.api
      .deleteStoreAddress(s)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.storeDraft.set(null);
          this.loadStores();
        },
        error: (e) => this.storeFailed(e),
      });
  }
  private storeFailed(e: { status?: number; error?: { message?: string } }) {
    this.busy.set(false);
    this.error.set(
      e.status === 409 || e.status === 400
        ? e.error?.message || '超商取貨地址未儲存，請重新開啟頁面核對。'
        : '操作未確認成功。請重新開啟頁面確認，不會自動重試。',
    );
  }
}
