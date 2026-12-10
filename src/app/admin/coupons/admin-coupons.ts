import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { fadingNotice } from '../admin-notice';
import { isoToTaipeiInput, taipeiText } from '../../services/promotions-admin';
import {
  AUTO_LABEL, AdminCoupon, AutoIssue, CouponInput, CouponKind, CouponUsage, CouponsApi, DiscountType, IssueResult, couponTerms,
} from '../../services/coupons';

type Status = 'active' | 'scheduled' | 'ended' | 'disabled';
const STATUS_LABEL: Record<Status, string> = { active: '進行中', scheduled: '未開始', ended: '已結束', disabled: '已停用' };
interface Draft {
  id: string | null; version: string | null; kind: CouponKind; name: string; code: string; audience: 'all' | 'members'; autoIssue: AutoIssue;
  discountType: DiscountType; amountOff: number | null; zhe: number | null; maxDiscount: number | null; minAmount: number | null;
  validDays: number | null; totalLimit: number | null; perBuyerLimit: number | null; starts: string; ends: string; enabled: boolean;
}
const DAY = 86400e3;
const day = (offset: number) => isoToTaipeiInput(new Date(Date.now() + offset * DAY).toISOString()).slice(0, 10);
function blank(kind: CouponKind): Draft {
  return {
    id: null, version: null, kind, name: '', code: '', audience: 'all', autoIssue: 'none', discountType: 'amount', amountOff: 100, zhe: 90,
    maxDiscount: null, minAmount: null, validDays: kind === 'member' ? 30 : null, totalLimit: null, perBuyerLimit: kind === 'code' ? 1 : null,
    starts: `${day(0)}T00:00`, ends: `${day(kind === 'member' ? 365 : 30)}T23:59`, enabled: true,
  };
}
/** Taipei wall time from <input type="datetime-local"> to the API's UTC instant. */
const toIso = (v: string) => new Date(`${v}:00+08:00`).toISOString();
const batch = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');

/**
 * 後台 › 優惠券 (schema 063): 優惠代碼 the buyer types, and 會員優惠券 given to members (生日券 / 首購券 automatically,
 * or by hand here). Coupons are switched off, never deleted, so orders can always name the coupon they used.
 */
@Component({
  selector: 'app-admin-coupons',
  imports: [FormsModule],
  templateUrl: './admin-coupons.html',
  styleUrls: ['../promotions/promotions.css', './admin-coupons.css'],
})
export class AdminCoupons {
  private readonly api = inject(CouponsApi);
  readonly rows = signal<AdminCoupon[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly message = fadingNotice();
  readonly formError = signal('');
  readonly filter = signal<'all' | Status>('all');
  readonly statusLabel = STATUS_LABEL;
  readonly autoLabel = AUTO_LABEL;
  readonly autoKinds: AutoIssue[] = ['none', 'birthday', 'first_order'];
  readonly terms = couponTerms;
  readonly when = taipeiText;
  readonly filters: { id: 'all' | Status; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'active', label: '進行中' }, { id: 'scheduled', label: '未開始' }, { id: 'ended', label: '已結束' }, { id: 'disabled', label: '已停用' },
  ];
  constructor() { this.load(); }
  status(c: AdminCoupon, now = Date.now()): Status {
    if (!c.isEnabled) return 'disabled';
    if (Date.parse(c.startsAt) > now) return 'scheduled';
    if (Date.parse(c.endsAt) <= now) return 'ended';
    return 'active';
  }
  readonly shown = computed(() => this.rows().filter((c) => this.filter() === 'all' || this.status(c) === this.filter()));
  nt(n: number) { return n.toLocaleString('en-US'); }
  count(f: 'all' | Status) { return f === 'all' ? this.rows().length : this.rows().filter((c) => this.status(c) === f).length; }
  filterLabel() { return this.filters.find((f) => f.id === this.filter())?.label ?? ''; }
  private fail(e: unknown, fallback: string) {
    const body = (e as HttpErrorResponse)?.error;
    return typeof body?.message === 'string' ? body.message : fallback;
  }
  load() {
    this.loading.set(true);
    this.error.set('');
    this.api.adminList().subscribe({
      next: (r) => { this.rows.set(r.items); this.loading.set(false); },
      error: (e) => { this.error.set(this.fail(e, '優惠券載入失敗')); this.loading.set(false); },
    });
  }
  /** 「限會員・每人 1 次・共 500 次」 or 「生日券・發放後 30 天內有效」. */
  rules(c: AdminCoupon) {
    if (c.kind === 'code') return [c.audience === 'members' ? '限會員' : '所有人（含訪客）', c.perBuyerLimit ? `每人限用 ${c.perBuyerLimit} 次` : '', c.totalLimit ? `共 ${c.totalLimit.toLocaleString('en-US')} 次` : ''].filter(Boolean).join('・');
    return `${{ none: '手動發放', birthday: '生日券', first_order: '首購券' }[c.autoIssue]}・發放後 ${c.validDays} 天內有效`;
  }

  // ---------- editor ----------
  readonly editing = signal(false);
  draft: Draft = blank('code');
  private readonly editor = viewChild<ElementRef<HTMLDialogElement>>('editor');
  private readonly openEditor = effect(() => { const d = this.editor()?.nativeElement; if (d && !d.open) d.showModal(); });
  startCreate(kind: CouponKind) { this.draft = blank(kind); this.formError.set(''); this.editing.set(true); }
  startEdit(c: AdminCoupon) {
    this.draft = {
      id: c.id, version: c.version, kind: c.kind, name: c.name, code: c.code ?? '', audience: c.audience, autoIssue: c.autoIssue,
      discountType: c.discountType, amountOff: c.amountOff, zhe: c.percentOff == null ? 90 : 100 - c.percentOff, maxDiscount: c.maxDiscount,
      minAmount: c.minAmount, validDays: c.validDays, totalLimit: c.totalLimit, perBuyerLimit: c.perBuyerLimit,
      starts: isoToTaipeiInput(c.startsAt), ends: isoToTaipeiInput(c.endsAt), enabled: c.isEnabled,
    };
    this.formError.set('');
    this.editing.set(true);
  }
  close() { this.editor()?.nativeElement.close(); this.editing.set(false); }
  private input(d: Draft): CouponInput {
    const n = (v: number | null) => (v === null || v === undefined || (v as unknown) === '' ? null : Number(v));
    return {
      kind: d.kind, name: d.name, discountType: d.discountType, startsAt: toIso(d.starts), endsAt: toIso(d.ends), isEnabled: d.enabled,
      ...(d.kind === 'code' ? { code: d.code.trim().toUpperCase(), audience: d.audience, totalLimit: n(d.totalLimit), perBuyerLimit: n(d.perBuyerLimit) }
        : { autoIssue: d.autoIssue, validDays: n(d.validDays) }),
      ...(d.discountType === 'amount' ? { amountOff: n(d.amountOff) } : {}),
      ...(d.discountType === 'percent' ? { percentOff: d.zhe == null ? null : 100 - Number(d.zhe), maxDiscount: n(d.maxDiscount) } : {}),
      minAmount: n(d.minAmount), ...(d.version ? { version: d.version } : {}),
    };
  }
  async save() {
    const d = this.draft;
    if (!d.name.trim()) { this.formError.set('請填寫名稱'); return; }
    if (d.discountType === 'percent' && (!Number.isInteger(Number(d.zhe)) || Number(d.zhe) < 5 || Number(d.zhe) > 99)) { this.formError.set('折數請填 5～99（例如 85 折填 85，9 折填 90）'); return; }
    if (!d.starts || !d.ends) { this.formError.set('請填寫開始與結束時間'); return; }
    this.saving.set(true);
    this.formError.set('');
    try {
      const v = this.input(d);
      if (d.id) await firstValueFrom(this.api.update(d.id, v)); else await firstValueFrom(this.api.create(v));
      this.close();
      this.message.set(d.id ? '已儲存優惠券' : '已新增優惠券');
      this.load();
    } catch (e) {
      this.formError.set(this.fail(e, '儲存失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }
  async toggle(c: AdminCoupon) {
    this.saving.set(true);
    this.error.set('');
    try {
      this.startEdit(c);
      this.editing.set(false);
      await firstValueFrom(this.api.update(c.id, this.input({ ...this.draft, enabled: !c.isEnabled })));
      this.message.set(c.isEnabled ? `已停用「${c.name}」` : `已啟用「${c.name}」`);
      this.load();
    } catch (e) {
      this.error.set(this.fail(e, '更新失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }

  // ---------- 發放 (member coupons) ----------
  readonly issuing = signal<AdminCoupon | null>(null);
  emails = '';
  private issueBatch = '';
  readonly issueResult = signal<IssueResult | null>(null);
  private readonly issueDialog = viewChild<ElementRef<HTMLDialogElement>>('issueDialog');
  private readonly openIssue = effect(() => { const d = this.issueDialog()?.nativeElement; if (d && !d.open) d.showModal(); });
  startIssue(c: AdminCoupon) { this.issuing.set(c); this.emails = ''; this.issueBatch = batch(); this.issueResult.set(null); this.formError.set(''); }
  closeIssue() { this.issueDialog()?.nativeElement.close(); this.issuing.set(null); }
  async issue() {
    const c = this.issuing();
    if (!c || !this.emails.trim()) { this.formError.set('請輸入會員 Email'); return; }
    this.saving.set(true);
    this.formError.set('');
    try {
      const r = await firstValueFrom(this.api.issue(c.id, this.emails, this.issueBatch));
      this.issueResult.set(r);
      this.issueBatch = batch();
      this.load();
    } catch (e) {
      this.formError.set(this.fail(e, '發放失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }

  // ---------- 使用紀錄 ----------
  readonly usageOf = signal<AdminCoupon | null>(null);
  readonly usage = signal<CouponUsage | null>(null);
  private readonly usageDialog = viewChild<ElementRef<HTMLDialogElement>>('usageDialog');
  private readonly openUsage = effect(() => { const d = this.usageDialog()?.nativeElement; if (d && !d.open) d.showModal(); });
  showUsage(c: AdminCoupon, page = 1) {
    this.usageOf.set(c);
    if (page === 1) this.usage.set(null);
    this.api.usage(c.id, page).subscribe({
      next: (u) => this.usage.set(u),
      error: (e) => { this.error.set(this.fail(e, '使用紀錄載入失敗')); this.closeUsage(); },
    });
  }
  closeUsage() { this.usageDialog()?.nativeElement.close(); this.usageOf.set(null); }
}
