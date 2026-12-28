import { dialogs } from '../../shared/dialog';
import { Component, ElementRef, computed, effect, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { fadingNotice } from '../admin-notice';
import { PromotionsAdminApi, isoToTaipeiInput, taipeiText } from '../../services/promotions-admin';
import {
  AUDIENCE_LABEL, AUTO_LABEL, AdminCoupon, AutoIssue, CouponAudience, CouponInput, CouponKind, CouponScope, CouponUsage, CouponsApi, DiscountType, IssueResult, SCOPE_LABEL, couponTerms, openEnded,
} from '../../services/coupons';

import { OrderNoPipe } from '../../shared/order-no';
type Status = 'active' | 'scheduled' | 'ended' | 'disabled';
/** 「全部」 folds away coupons that ended (or were switched off) this many days ago; their own tabs still list them. */
const OLD_DAYS = 30;
/** Rows listed at once; 「顯示更多」 adds as many again. */
const LIST_PAGE = 50;
const STATUS_LABEL: Record<Status, string> = { active: '進行中', scheduled: '未開始', ended: '已結束', disabled: '已停用' };
interface Draft {
  id: string | null; version: string | null; kind: CouponKind; scope: CouponScope; name: string; campaignTag: string; code: string; audience: CouponAudience; autoIssue: AutoIssue;
  discountType: DiscountType; amountOff: number | null; zhe: number | null; maxDiscount: number | null; minAmount: number | null;
  validDays: number | null; totalLimit: number | null; perBuyerLimit: number | null; starts: string; ends: string; noEnd: boolean; enabled: boolean;
}
const DAY = 86400e3;
const AUDIENCE_TIER = { white: '會員', blue: '藍鑽以上會員', red: '紅鑽會員' } as const;
const day = (offset: number) => isoToTaipeiInput(new Date(Date.now() + offset * DAY).toISOString()).slice(0, 10);
function blank(kind: CouponKind): Draft {
  return {
    id: null, version: null, kind, scope: 'goods', name: '', campaignTag: '', code: '', audience: 'all', autoIssue: 'none', discountType: 'amount', amountOff: 100, zhe: 90,
    maxDiscount: null, minAmount: null, validDays: kind === 'member' ? 30 : null, totalLimit: null, perBuyerLimit: kind === 'code' ? 1 : null,
    starts: `${day(0)}T00:00`, ends: `${day(kind === 'member' ? 365 : 30)}T23:59`, noEnd: false, enabled: true,
  };
}
/** Taipei wall time from <input type="datetime-local"> to the API's UTC instant. */
const toIso = (v: string) => new Date(`${v}:00+08:00`).toISOString();
const batch = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');

/**
 * 後台 › 優惠券 (schema 063): 優惠代碼 the buyer types, and 會員優惠券 given to members (生日券 / 首購券 automatically,
 * or by hand here). Only a switched-off coupon can be deleted; the record stays (064) so orders can always name it.
 */
@Component({
  selector: 'app-admin-coupons',
  imports: [OrderNoPipe, FormsModule],
  templateUrl: './admin-coupons.html',
  styleUrls: ['../promotions/promotions.css', './admin-coupons.css'],
})
export class AdminCoupons {
  private readonly api = inject(CouponsApi);
  private readonly promotionsApi = inject(PromotionsAdminApi);
  readonly rows = signal<AdminCoupon[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly message = fadingNotice();
  readonly formError = signal('');
  readonly filter = signal<'all' | Status>('all');
  readonly statusLabel = STATUS_LABEL;
  readonly autoLabel = AUTO_LABEL;
  readonly autoKinds: AutoIssue[] = ['none', 'birthday', 'first_order', 'first_treatment', 'referral_welcome', 'referral_reward', 'tier_blue', 'tier_red'];
  readonly audiences: CouponAudience[] = ['all', 'members', 'blue', 'red'];
  readonly audienceLabel = AUDIENCE_LABEL;
  readonly scopes: CouponScope[] = ['goods', 'treatment', 'all'];
  readonly openEnded = openEnded;
  readonly scopeLabel = SCOPE_LABEL;
  /** 療程券 cannot be free shipping (087). */
  setScope(scope: CouponScope) {
    const d = this.draft;
    d.scope = scope;
    if (scope === 'treatment' && d.discountType === 'free_shipping') d.discountType = 'amount';
  }
  /** 療程首次體驗券 (087) is always for 療程. */
  setAutoIssue(a: AutoIssue) {
    this.draft.autoIssue = a;
    if (a === 'first_treatment') this.setScope('treatment');
  }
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
  /** 活動標籤 filter: '' = every tag. */
  readonly tagFilter = signal('');
  readonly campaignTags = computed(() => [...new Set(this.rows().map((c) => c.campaignTag).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  /** Editor suggestions: this page's tags plus those used on 行銷活動. */
  private readonly sharedTags = signal<string[]>([]);
  readonly suggestedTags = computed(() => [...new Set([...this.campaignTags(), ...this.sharedTags()])].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  /** Name or 優惠代碼 search; while searching nothing is folded away. */
  readonly nameQuery = signal('');
  private readonly named = computed(() => {
    const q = this.nameQuery().trim().toLowerCase();
    return q ? this.rows().filter((c) => c.name.toLowerCase().includes(q) || (c.code ?? '').toLowerCase().includes(q)) : this.rows();
  });
  private readonly tagged = computed(() => (this.tagFilter() ? this.named().filter((c) => c.campaignTag === this.tagFilter()) : this.named()));
  private readonly filtered = computed(() => this.tagged().filter((c) => this.filter() === 'all' || this.status(c) === this.filter()));
  readonly oldDays = OLD_DAYS;
  readonly showOld = signal(false);
  private isOld = (c: AdminCoupon) => { const s = this.status(c); return (s === 'ended' || s === 'disabled') && Date.parse(c.endsAt) < Date.now() - OLD_DAYS * 86_400_000; };
  private readonly folding = computed(() => this.filter() === 'all' && !this.showOld() && !this.nameQuery().trim());
  readonly hiddenOld = computed(() => (this.folding() ? this.filtered().filter(this.isOld).length : 0));
  private readonly listed = computed(() => (this.folding() ? this.filtered().filter((c) => !this.isOld(c)) : this.filtered()));
  /** Back to the first page whenever the tab, the tag, the search or the folding changes. */
  readonly limit = linkedSignal({ source: () => [this.filter(), this.tagFilter(), this.showOld(), this.nameQuery()], computation: () => LIST_PAGE });
  readonly shown = computed(() => this.listed().slice(0, this.limit()));
  readonly moreCount = computed(() => this.listed().length - this.shown().length);
  showMoreRows() { this.limit.update((n) => n + LIST_PAGE); }
  nt(n: number) { return n.toLocaleString('en-US'); }
  count(f: 'all' | Status) { return f === 'all' ? this.tagged().length : this.tagged().filter((c) => this.status(c) === f).length; }
  filterLabel() { return (this.tagFilter() ? `「${this.tagFilter()}」` : '') + (this.filter() === 'all' ? '' : this.filters.find((f) => f.id === this.filter())?.label ?? ''); }
  private fail(e: unknown, fallback: string) {
    const body = (e as HttpErrorResponse)?.error;
    return typeof body?.message === 'string' ? body.message : fallback;
  }
  load() {
    this.promotionsApi.campaignTags().subscribe({ next: (r) => this.sharedTags.set(r.items ?? []), error: () => this.sharedTags.set([]) });
    this.loading.set(true);
    this.error.set('');
    this.api.adminList().subscribe({
      next: (r) => {
        this.rows.set(r.items);
        if (this.tagFilter() && !this.campaignTags().includes(this.tagFilter())) this.tagFilter.set('');
        this.loading.set(false);
      },
      error: (e) => { this.error.set(this.fail(e, '優惠券載入失敗')); this.loading.set(false); },
    });
  }
  /** 「限會員・每人 1 次・共 500 次」 or 「生日券・發放後 30 天內有效」. */
  rules(c: AdminCoupon) {
    const trial = c.scope && c.scope !== 'goods' ? '適用' + SCOPE_LABEL[c.scope] + '・' : '';
    if (c.kind === 'code') return trial + [AUDIENCE_LABEL[c.audience] ?? '所有人（含訪客）', c.perBuyerLimit ? `每人限用 ${c.perBuyerLimit} 次` : '', c.totalLimit ? `共 ${c.totalLimit.toLocaleString('en-US')} 次` : ''].filter(Boolean).join('・');
    return trial + `${{ none: '手動發放', birthday: '生日券', first_order: '首購券', first_treatment: '療程首次體驗券', referral_welcome: '推薦好友・新會員券', referral_reward: '推薦好友・推薦人券', tier_blue: '藍鑽升級禮', tier_red: '紅鑽升級禮' }[c.autoIssue]}・發放後 ${c.validDays} 天內有效`;
  }

  // ---------- editor ----------
  readonly editing = signal(false);
  draft: Draft = blank('code');
  private readonly editor = viewChild<ElementRef<HTMLDialogElement>>('editor');
  private readonly openEditor = effect(() => { const d = this.editor()?.nativeElement; if (d && !d.open) d.showModal(); });
  startCreate(kind: CouponKind) { this.draft = blank(kind); this.formError.set(''); this.editing.set(true); }
  startEdit(c: AdminCoupon) {
    this.draft = {
      id: c.id, version: c.version, kind: c.kind, scope: c.scope ?? 'goods', name: c.name, campaignTag: c.campaignTag ?? '', code: c.code ?? '', audience: c.audience, autoIssue: c.autoIssue,
      discountType: c.discountType, amountOff: c.amountOff, zhe: c.percentOff == null ? 90 : 100 - c.percentOff, maxDiscount: c.maxDiscount,
      minAmount: c.minAmount, validDays: c.validDays, totalLimit: c.totalLimit, perBuyerLimit: c.perBuyerLimit,
      starts: isoToTaipeiInput(c.startsAt), ends: c.noEnd || openEnded(c.endsAt) ? `${day(365)}T23:59` : isoToTaipeiInput(c.endsAt), noEnd: !!c.noEnd || openEnded(c.endsAt), enabled: c.isEnabled,
    };
    this.formError.set('');
    this.editing.set(true);
  }
  close() { this.editor()?.nativeElement.close(); this.editing.set(false); }
  private input(d: Draft): CouponInput {
    const n = (v: number | null) => (v === null || v === undefined || (v as unknown) === '' ? null : Number(v));
    return {
      kind: d.kind, scope: d.scope, name: d.name, campaignTag: d.campaignTag.trim(), discountType: d.discountType, isEnabled: d.enabled,
      // 不限時間: starts now (or when it already started) and never ends.
      ...(d.noEnd ? { noEnd: true, startsAt: d.id && Date.parse(toIso(d.starts)) < Date.now() ? toIso(d.starts) : new Date().toISOString() } : { startsAt: toIso(d.starts), endsAt: toIso(d.ends) }),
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
    if (!d.noEnd && (!d.starts || !d.ends)) { this.formError.set('請填寫開始與結束時間，或勾選「不限時間」'); return; }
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
  /** Deletes a switched-off coupon: it leaves this list; orders and given coupons keep it. */
  async remove(c: AdminCoupon) {
    if (c.isEnabled) return;
    if (!(await dialogs.confirm(`確定刪除「${c.name}」？刪除後不再顯示於此列表，也無法復原；已使用的訂單紀錄不受影響${c.code ? `，代碼 ${c.code} 也不能再用於新的優惠券` : ''}。`, { okText: '刪除', danger: true }))) return;
    this.saving.set(true);
    this.error.set('');
    try {
      await firstValueFrom(this.api.remove(c.id, c.version));
      this.message.set(`已刪除「${c.name}」`);
      this.load();
    } catch (e) {
      this.error.set(this.fail(e, '刪除失敗，請稍後再試'));
      this.load();
    } finally { this.saving.set(false); }
  }

  // ---------- 發放 (member coupons) ----------
  readonly issuing = signal<AdminCoupon | null>(null);
  emails = '';
  /** 發放對象: Email 名單, or every member of a 會員等級 and up (084). */
  issueTo: 'emails' | 'white' | 'blue' | 'red' = 'emails';
  private issueBatch = '';
  readonly issueResult = signal<IssueResult | null>(null);
  private readonly issueDialog = viewChild<ElementRef<HTMLDialogElement>>('issueDialog');
  private readonly openIssue = effect(() => { const d = this.issueDialog()?.nativeElement; if (d && !d.open) d.showModal(); });
  startIssue(c: AdminCoupon) { this.issuing.set(c); this.emails = ''; this.issueTo = 'emails'; this.issueBatch = batch(); this.issueResult.set(null); this.formError.set(''); }
  closeIssue() { this.issueDialog()?.nativeElement.close(); this.issuing.set(null); }
  async issue() {
    const c = this.issuing();
    if (!c) return;
    const tier = this.issueTo === 'emails' ? null : this.issueTo;
    if (!tier && !this.emails.trim()) { this.formError.set('請輸入會員 Email'); return; }
    if (tier && !(await dialogs.confirm(`確定發給所有${AUDIENCE_TIER[tier]}？每位會員一張，並收到站內通知。`))) return;
    this.saving.set(true);
    this.formError.set('');
    try {
      const r = await firstValueFrom(tier ? this.api.issueToTier(c.id, tier, this.issueBatch) : this.api.issue(c.id, this.emails, this.issueBatch));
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
