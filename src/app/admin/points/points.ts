import { fadingNotice } from '../admin-notice';
﻿import { Component, DestroyRef, inject, signal, computed, OnInit } from '@angular/core';
import { DecimalPipe, JsonPipe } from '@angular/common';
import { ViewChild } from '@angular/core';
import { CampaignDrafts } from './campaign-drafts';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { timeout } from 'rxjs';
import { PointsService } from '../../services/points';
import { environment } from '../../../enviroments/enviroment';
interface Rule {
  id: string;
  name: string;
  status: string;
  earnPoints: number;
  perAmount: number;
  minOrderAmount: number;
  grantEvent: string;
  maturityDays: number;
}
type PendingRule =
  | { kind: 'replace'; key: string; ruleId: string; expectedActiveId: string }
  | { kind: 'draft'; key: string; name: string };
interface RuleResult { activeRuleId?: string; retiredRuleId?: string; ruleId?: string; status?: string; }
interface Item {
  productId: string;
  name: string;
  stock: number;
  productStatus: string;
  pointsCost: number;
  status: string;
  perOrderLimit: number;
  shippingMode: string;
  shippingFee: number | null;
  freeShippingMinPoints: number | null;
}
interface Audit {
  ok: boolean;
  ledger: { pending: number; available: number; debt: number };
  issues: Array<{ code: string; [key: string]: unknown }>;
  expiredBacklog: number;
}
@Component({
  selector: 'app-admin-points',
  imports: [FormsModule, RouterLink, DecimalPipe, JsonPipe, CampaignDrafts],
  templateUrl: './points.html',
  styleUrl: './points.css',
})
export class AdminPoints implements OnInit {
  tab = signal<'campaigns' | 'rules' | 'audit'>('campaigns');
  @ViewChild(CampaignDrafts) campaigns?: CampaignDrafts;
  private http = inject(HttpClient);
  private api = inject(PointsService);
  private base = environment.apiUrl + '/admin/points';
  private version = 0;
  rules = signal<Rule[] | null>(null);
  items = signal<Item[] | null>(null);
  ruleError = signal('');
  activationEnabled = signal(false);
  ruleBusy = signal(false);
  ruleUnknown = signal(false);
  ruleIdentityChanged = signal(false);
  selectedRule = signal<string | null>(null);
  ruleNotice = fadingNotice();
  pendingRule: PendingRule | null = null;
  draftName = '';
  itemError = signal('');
  search = signal('');
  memberId = signal('');
  result = signal<Audit | null>(null);
  auditError = signal('');
  busy = signal(false);
  queriedId = signal('');
  filtered = computed(
    () =>
      this.items()?.filter((i) =>
        (i.productId + ' ' + i.name)
          .toLocaleLowerCase()
          .includes(this.search().trim().toLocaleLowerCase()),
      ) ?? [],
  );
  statuses: Record<string, string> = {
    draft: '草稿',
    active: '啟用版本',
    paused: '暫停',
    retired: '已退役',
  };
  shipping: Record<string, string> = {
    free: '免運設定',
    fixed: '固定運費（付款政策未決）',
    threshold_free: '點數門檻免運（政策未決）',
    free_over_points: '點數門檻免運（政策未決）',
    restricted: '特殊配送（尚未開放）',
  };
  issueNames: Record<string, string> = {
    ACCOUNT_LEDGER_MISMATCH: '帳戶快取與帳本不一致',
    LOTS_LEDGER_MISMATCH: '批次與帳本不一致',
    TXN_ALLOCATION_MISMATCH: '扣點與分配不一致',
    LOT_OVER_ALLOCATED: '批次分配超額',
    NEGATIVE_LEDGER_BALANCE: '帳本出現負餘額',
    LOT_EXPIRY_INVALID: '批次效期異常',
    VOID_LOT_HAS_BALANCE: '撤銷批次仍有餘額',
  };
  constructor() {
    this.api.watchIdentity(() => {
      this.campaigns?.reset();
      this.version++;
      this.rules.set(null);
      this.activationEnabled.set(false);
      if (this.pendingRule) this.ruleUnknown.set(true);
      this.ruleIdentityChanged.set(true);
      this.selectedRule.set(null);
      this.draftName = '';
      this.ruleBusy.set(false);
      this.items.set(null);
      this.result.set(null);
      this.memberId.set('');
      this.queriedId.set('');
      this.busy.set(false);
      this.ruleError.set('登入身分已變更，請重新載入。');
      this.itemError.set('登入身分已變更，請重新載入。');
    }, inject(DestroyRef));
  }
  ngOnInit() {
    this.load();
  }
  private message(e: any) {
    return e?.status === 503 && e.error?.enabled === false
      ? '點數功能尚未開放；目前無法讀取正式設定。'
      : e?.status === 401 || e?.status === 403
        ? '登入逾時或沒有管理權限，請重新登入。'
        : '資料暫時無法讀取，不能視為空設定或零餘額。';
  }
  load() {
    if (this.ruleBusy() || this.ruleUnknown() || this.ruleIdentityChanged()) return;
    this.rules.set(null);
    this.items.set(null);
    this.ruleError.set('');
    this.itemError.set('');
    this.api
      .scoped(this.http.get<{ items: Rule[]; activationEnabled?: boolean }>(this.base + '/rules', { withCredentials: true }))
      .subscribe({
        next: (r) => { this.rules.set(r.items); this.activationEnabled.set(r.activationEnabled === true); },
        error: (e) => this.ruleError.set(this.message(e)),
      });
  }
  activeRule(): Rule | undefined {
    const active = this.rules()?.filter(rule => rule.status === 'active') ?? [];
    return active.length === 1 ? active[0] : undefined;
  }
  private approvedRule(rule: Rule): boolean {
    return rule.earnPoints === 1 && rule.perAmount === 1 && rule.minOrderAmount === 0 &&
      rule.grantEvent === 'order_completed' && rule.maturityDays === 8;
  }
  hasApprovedActiveRule(): boolean {
    const active = this.activeRule();
    return !!active && this.approvedRule(active);
  }
  canSelectRule(rule: Rule): boolean {
    const active = this.activeRule();
    return this.activationEnabled() && !this.ruleBusy() && !this.ruleUnknown() && !this.ruleIdentityChanged() &&
      !!active && this.approvedRule(active) && rule.status === 'draft' && this.approvedRule(rule);
  }
  createApprovedDraft() {
    const name = this.draftName.trim();
    if (!this.activationEnabled() || this.ruleBusy() || this.ruleUnknown() || this.ruleIdentityChanged()) return;
    if (!name || name.length > 100) { this.ruleError.set('請填寫 100 字內的規則名稱。'); return; }
    this.pendingRule = { kind: 'draft', key: crypto.randomUUID(), name };
    const pending = this.pendingRule;
    this.ruleBusy.set(true); this.ruleError.set(''); this.ruleNotice.set('');
    this.api.scoped(this.http.post<RuleResult>(this.base + '/rules/approved-drafts', { name },
      { withCredentials: true, headers: { 'Idempotency-Key': pending.key } }).pipe(timeout(15000))).subscribe({
      next: result => this.acceptRuleResult(result),
      error: (error: unknown) => this.ruleRequestError(error),
    });
  }
  activateRule() {
    const rule = this.rules()?.find(item => item.id === this.selectedRule()), active = this.activeRule();
    if (!rule || !active || !this.canSelectRule(rule)) return;
    this.pendingRule = { kind: 'replace', key: crypto.randomUUID(), ruleId: rule.id, expectedActiveId: active.id };
    const pending = this.pendingRule;
    this.ruleBusy.set(true); this.ruleError.set(''); this.ruleNotice.set('');
    this.api.scoped(this.http.post<RuleResult>(
      this.base + '/rules/' + encodeURIComponent(pending.ruleId) + '/activate',
      { expectedActiveId: pending.expectedActiveId },
      { withCredentials: true, headers: { 'Idempotency-Key': pending.key } },
    ).pipe(timeout(15000))).subscribe({
      next: result => this.acceptRuleResult(result),
      error: (error: unknown) => this.ruleRequestError(error),
    });
  }
  private ruleRequestError(error: unknown) {
    this.ruleBusy.set(false);
    if (!(error instanceof HttpErrorResponse) || error.status === 0 || error.status >= 500 || error.error?.outcome === 'unknown') {
      this.ruleUnknown.set(true);
      this.ruleError.set('操作結果尚未確認，請保留原請求鍵並查詢，不要重送。');
    } else {
      this.pendingRule = null; this.selectedRule.set(null); this.activationEnabled.set(false);
      this.ruleError.set(error.error?.message || '操作未完成，請重新載入核對。');
    }
  }
  lookupActivation() {
    if (!this.pendingRule || !this.ruleUnknown() || this.ruleBusy() || this.ruleIdentityChanged()) return;
    this.ruleBusy.set(true);
    const kind = this.pendingRule.kind === 'draft' ? 'draft-requests' : 'activation-requests';
    this.api.scoped(this.http.get<{ status: string; result?: RuleResult }>(
      this.base + '/rules/' + kind + '/' + encodeURIComponent(this.pendingRule.key),
      { withCredentials: true },
    ).pipe(timeout(15000))).subscribe({
      next: response => {
        if (response.status === 'committed' && response.result) this.acceptRuleResult(response.result);
        else { this.ruleBusy.set(false); this.ruleError.set('尚無可確認的提交紀錄，請保留原請求鍵並停止重送。'); }
      },
      error: () => { this.ruleBusy.set(false); this.ruleError.set('無法查詢原請求，請保留原請求鍵並停止重送。'); },
    });
  }
  private acceptRuleResult(result: RuleResult) {
    this.ruleBusy.set(false);
    const pending = this.pendingRule;
    const valid = pending?.kind === 'replace'
      ? result?.activeRuleId === pending.ruleId && result?.retiredRuleId === pending.expectedActiveId
      : pending?.kind === 'draft' && result?.status === 'draft' && typeof result.ruleId === 'string' &&
        /^[1-9]\d{0,19}$/.test(result.ruleId) && BigInt(result.ruleId) <= 18446744073709551615n;
    if (!valid) {
      this.ruleUnknown.set(true); this.ruleError.set('回應與原請求不符，請保留原請求鍵並停止操作。'); return;
    }
    this.pendingRule = null; this.ruleUnknown.set(false); this.selectedRule.set(null);
    this.ruleError.set('');
    this.ruleNotice.set(pending?.kind === 'draft' ? '已建立核准規則草稿；尚未啟用。' : '已啟用核准規則並退役舊規則。');
    this.draftName = ''; this.load();
  }
  changeMember(value: string) {
    this.version++;
    this.memberId.set(value);
    this.result.set(null);
    this.queriedId.set('');
    this.auditError.set('');
    this.busy.set(false);
  }
  reconcile() {
    // 會員編號 (CY260001) or the internal number.
    const id = this.memberId().trim().toUpperCase().replace(/^#/, '');
    if (!/^CY\d{6,}$/.test(id) && (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647)) {
      this.auditError.set('請輸入有效的會員編號。');
      return;
    }
    if (this.busy()) return;
    const version = ++this.version;
    this.result.set(null);
    this.auditError.set('');
    this.busy.set(true);
    this.api
      .scoped(
        this.http.get<Audit>(this.base + '/members/' + id + '/reconciliation', {
          withCredentials: true,
        }),
      )
      .subscribe({
        next: (r) => {
          if (version !== this.version) return;
          this.result.set(r);
          this.queriedId.set(id);
          this.busy.set(false);
        },
        error: (e) => {
          if (version !== this.version) return;
          this.auditError.set(this.message(e));
          this.busy.set(false);
        },
      });
  }
}
