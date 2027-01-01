import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import { fadingNotice } from '../admin-notice';
import { PromotionsAdminApi, isoToTaipeiInput, taipeiText } from '../../services/promotions-admin';
import {
  POINT_AUTO_LABEL, POINT_GRANT_SOURCE_LABEL, PointAutoIssue, PointCampaign, PointCampaignInput, PointCampaignsApi, PointGrants, PointIssueResult,
} from '../../services/point-campaigns';

type Status = 'active' | 'scheduled' | 'ended' | 'disabled';
const STATUS_LABEL: Record<Status, string> = { active: '進行中', scheduled: '未開始', ended: '已結束', disabled: '已停用' };
const TIER_LABEL = { white: '會員', blue: '藍鑽以上會員', red: '紅鑽會員' } as const;
interface Draft {
  id: string | null; version: string | null; name: string; campaignTag: string; autoIssue: PointAutoIssue; points: number | null;
  starts: string; ends: string; noEnd: boolean; enabled: boolean;
}
const DAY = 86400e3;
const day = (offset: number) => isoToTaipeiInput(new Date(Date.now() + offset * DAY).toISOString()).slice(0, 10);
const blank = (): Draft => ({ id: null, version: null, name: '', campaignTag: '', autoIssue: 'none', points: 100, starts: `${day(0)}T00:00`, ends: `${day(30)}T23:59`, noEnd: false, enabled: true });
/** Taipei wall time from <input type="datetime-local"> to the API's UTC instant. */
const toIso = (v: string) => new Date(`${v}:00+08:00`).toISOString();

/**
 * 後台 › 行銷 › 點數活動 (schema 094), managed like 優惠券: 手動發放 (by e-mail or 會員等級), 問卷獎勵 (a 問卷 picks it),
 * 推薦好友 points for the referrer and the new member, and 商品評論 points (095) for stars and for approved text / pictures. Points are usable at once and valid for 12 months.
 */
@Component({
  selector: 'app-admin-point-campaigns',
  imports: [FormsModule, RouterLink],
  templateUrl: './admin-point-campaigns.html',
  styleUrls: ['../promotions/promotions.css', '../coupons/admin-coupons.css', './admin-point-campaigns.css'],
})
export class AdminPointCampaigns {
  private readonly api = inject(PointCampaignsApi);
  private readonly promotionsApi = inject(PromotionsAdminApi);
  readonly rows = signal<PointCampaign[]>([]);
  readonly ready = signal(true);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly message = fadingNotice();
  readonly formError = signal('');
  readonly filter = signal<'all' | Status>('all');
  readonly statusLabel = STATUS_LABEL;
  readonly autoLabel = POINT_AUTO_LABEL;
  readonly sourceLabel = POINT_GRANT_SOURCE_LABEL;
  readonly autoKinds: PointAutoIssue[] = ['none', 'event', 'referral_reward', 'referral_welcome', 'review_rating', 'review_text'];
  /** Given by itself: only one enabled campaign of the kind at a time. */
  automatic(a: PointAutoIssue) { return a !== 'none' && a !== 'event'; }
  readonly when = taipeiText;
  readonly filters: { id: 'all' | Status; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'active', label: '進行中' }, { id: 'scheduled', label: '未開始' }, { id: 'ended', label: '已結束' }, { id: 'disabled', label: '已停用' },
  ];
  constructor() { this.load(); }

  status(c: PointCampaign, now = Date.now()): Status {
    if (!c.isEnabled) return 'disabled';
    if (Date.parse(c.startsAt) > now) return 'scheduled';
    if (Date.parse(c.endsAt) <= now) return 'ended';
    return 'active';
  }
  readonly tagFilter = signal('');
  readonly nameQuery = signal('');
  readonly campaignTags = computed(() => [...new Set(this.rows().map((c) => c.campaignTag).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  private readonly sharedTags = signal<string[]>([]);
  readonly suggestedTags = computed(() => [...new Set([...this.campaignTags(), ...this.sharedTags()])].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  private readonly tagged = computed(() => {
    const q = this.nameQuery().trim().toLowerCase(), t = this.tagFilter();
    return this.rows().filter((c) => (!q || c.name.toLowerCase().includes(q)) && (!t || c.campaignTag === t));
  });
  readonly shown = computed(() => this.tagged().filter((c) => this.filter() === 'all' || this.status(c) === this.filter()));
  count(f: 'all' | Status) { return f === 'all' ? this.tagged().length : this.tagged().filter((c) => this.status(c) === f).length; }
  nt(n: number) { return n.toLocaleString('en-US'); }
  private fail(e: unknown, fallback: string) {
    const body = (e as HttpErrorResponse)?.error;
    return typeof body?.message === 'string' ? body.message : fallback;
  }
  load() {
    this.promotionsApi.campaignTags().subscribe({ next: (r) => this.sharedTags.set(r.items ?? []), error: () => this.sharedTags.set([]) });
    this.loading.set(true);
    this.error.set('');
    this.api.list().subscribe({
      next: (r) => { this.ready.set(r.ready); this.rows.set(r.items); this.loading.set(false); },
      error: (e) => { this.error.set(this.fail(e, '點數活動載入失敗')); this.loading.set(false); },
    });
  }
  /** What the way of giving means, for the list and the editor. */
  rule(a: PointAutoIssue) {
    return {
      none: '在列表按「發放」，以 Email 或會員等級發給會員；每位會員每個活動只會收到一次。',
      event: '在問卷的「填寫獎勵」選擇這個活動；會員填寫送出後立即獲得。',
      referral_reward: '以推薦碼註冊的好友第一筆訂單完成後，發給推薦人；每位好友一次。',
      referral_welcome: '以推薦碼註冊的新會員第一筆訂單完成後，發給新會員；每人一次。',
      review_rating: '會員送出商品評分後立即發給，幾顆星都一樣；每則評論一次。',
      review_text: '會員的心得或照片審核通過後發給，可與評分的點數累加；每則評論一次。活動期間內送出、之後才審核通過的也會發。',
    }[a];
  }

  // ---------- editor ----------
  readonly editing = signal(false);
  draft: Draft = blank();
  private readonly editor = viewChild<ElementRef<HTMLDialogElement>>('editor');
  private readonly openEditor = effect(() => { const d = this.editor()?.nativeElement; if (d && !d.open) d.showModal(); });
  startCreate() { this.draft = blank(); this.formError.set(''); this.editing.set(true); }
  private toDraft(c: PointCampaign): Draft {
    return { id: c.id, version: c.version, name: c.name, campaignTag: c.campaignTag, autoIssue: c.autoIssue, points: c.points, starts: isoToTaipeiInput(c.startsAt),
      ends: c.noEnd ? `${day(30)}T23:59` : isoToTaipeiInput(c.endsAt), noEnd: c.noEnd, enabled: c.isEnabled };
  }
  startEdit(c: PointCampaign) { this.draft = this.toDraft(c); this.formError.set(''); this.editing.set(true); }
  close() { this.editor()?.nativeElement.close(); this.editing.set(false); }
  private input(d: Draft): PointCampaignInput {
    return {
      name: d.name, campaignTag: d.campaignTag.trim(), autoIssue: d.autoIssue, points: d.points == null || (d.points as unknown) === '' ? null : Number(d.points), isEnabled: d.enabled,
      ...(d.noEnd ? { noEnd: true, startsAt: d.id && Date.parse(toIso(d.starts)) < Date.now() ? toIso(d.starts) : new Date().toISOString() } : { startsAt: toIso(d.starts), endsAt: toIso(d.ends) }),
      ...(d.version ? { version: d.version } : {}),
    };
  }
  async save() {
    const d = this.draft;
    if (!d.name.trim()) { this.formError.set('請填寫名稱'); return; }
    if (!Number.isInteger(Number(d.points)) || Number(d.points) < 1 || Number(d.points) > 100000) { this.formError.set('贈送點數請填 1～100,000 的整數'); return; }
    if (!d.noEnd && (!d.starts || !d.ends)) { this.formError.set('請填寫開始與結束時間，或選擇「不限時間」'); return; }
    this.saving.set(true);
    this.formError.set('');
    try {
      const v = this.input(d);
      if (d.id) await firstValueFrom(this.api.update(d.id, v)); else await firstValueFrom(this.api.create(v));
      this.close();
      this.message.set(d.id ? '已儲存點數活動' : '已新增點數活動');
      this.load();
    } catch (e) {
      this.formError.set(this.fail(e, '儲存失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }
  async toggle(c: PointCampaign) {
    this.saving.set(true);
    this.error.set('');
    try {
      await firstValueFrom(this.api.update(c.id, this.input({ ...this.toDraft(c), enabled: !c.isEnabled })));
      this.message.set(c.isEnabled ? `已停用「${c.name}」` : `已啟用「${c.name}」`);
      this.load();
    } catch (e) {
      this.error.set(this.fail(e, '更新失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }
  async remove(c: PointCampaign) {
    if (c.isEnabled) return;
    if (!(await dialogs.confirm(`確定刪除「${c.name}」？刪除後不再顯示於此列表，也無法復原；已發出的點數仍保留在會員帳上。`, { okText: '刪除', danger: true }))) return;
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

  // ---------- 發放 (手動發放) ----------
  readonly issuing = signal<PointCampaign | null>(null);
  emails = '';
  issueTo: 'emails' | 'white' | 'blue' | 'red' = 'emails';
  readonly issueResult = signal<PointIssueResult | null>(null);
  private readonly issueDialog = viewChild<ElementRef<HTMLDialogElement>>('issueDialog');
  private readonly openIssue = effect(() => { const d = this.issueDialog()?.nativeElement; if (d && !d.open) d.showModal(); });
  startIssue(c: PointCampaign) { this.issuing.set(c); this.emails = ''; this.issueTo = 'emails'; this.issueResult.set(null); this.formError.set(''); }
  closeIssue() { this.issueDialog()?.nativeElement.close(); this.issuing.set(null); }
  async issue() {
    const c = this.issuing();
    if (!c) return;
    const tier = this.issueTo === 'emails' ? null : this.issueTo;
    if (!tier && !this.emails.trim()) { this.formError.set('請輸入會員 Email'); return; }
    if (tier && !(await dialogs.confirm(`確定發給所有${TIER_LABEL[tier]}？每位會員 ${this.nt(c.points)} 點，並收到站內通知。`))) return;
    this.saving.set(true);
    this.formError.set('');
    try {
      this.issueResult.set(await firstValueFrom(tier ? this.api.issueToTier(c.id, tier) : this.api.issue(c.id, this.emails)));
      this.load();
    } catch (e) {
      this.formError.set(this.fail(e, '發放失敗，請稍後再試'));
    } finally { this.saving.set(false); }
  }

  // ---------- 發放紀錄 ----------
  readonly grantsOf = signal<PointCampaign | null>(null);
  readonly grants = signal<PointGrants | null>(null);
  private readonly grantsDialog = viewChild<ElementRef<HTMLDialogElement>>('grantsDialog');
  private readonly openGrants = effect(() => { const d = this.grantsDialog()?.nativeElement; if (d && !d.open) d.showModal(); });
  showGrants(c: PointCampaign, page = 1) {
    this.grantsOf.set(c);
    if (page === 1) this.grants.set(null);
    this.api.grants(c.id, page).subscribe({
      next: (g) => this.grants.set(g),
      error: (e) => { this.error.set(this.fail(e, '發放紀錄載入失敗')); this.closeGrants(); },
    });
  }
  closeGrants() { this.grantsDialog()?.nativeElement.close(); this.grantsOf.set(null); }
}
