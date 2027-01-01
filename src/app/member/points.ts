import { HELP, HelpTip } from '../shared/help-tip';
import { MemberPageHeader } from './member-page-header';
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';
import {
  ExpiringLot,
  PointsFailure,
  PointsService,
  PointsSummary,
  PointsTransaction,
  PendingPointsLot,
  pointsFailure,
} from '../services/points';

type Load<T> = { state: 'loading' } | { state: 'ok'; data: T } | { state: 'error'; why: PointsFailure };

export const POINTS_TYPE_LABELS: Record<string, string> = {
  earn: '點數入帳（待生效）',
  activate: '點數生效',
  redeem: '兌換使用',
  expire: '點數到期',
  revoke: '點數撤銷',
  adjust: '人工調整',
  reversal: '沖正',
};
/** 獎勵點數 (094). */
export const POINTS_REWARD_LABELS: Record<string, string> = { survey: '問卷獎勵', referral: '推薦好友獎勵', referral_welcome: '推薦好友獎勵', manual: '點數贈送', review: '評論獎勵' };

@Component({
  selector: 'app-points-page',
  imports: [HelpTip, MemberPageHeader, DatePipe, DecimalPipe, RouterLink],
  templateUrl: './points.html',
  styleUrl: './points.css',
})
export class PointsPage implements OnInit {
  readonly help = HELP;
  private readonly destroy=inject(DestroyRef);
  private refreshId=0;
  constructor() { this.destroy.onDestroy(()=>this.refreshId++);this.api.watchIdentity(() => { this.refreshId++;this.summary.set({state:'error',why:'login'});this.expiring.set({state:'error',why:'login'});this.history.set({state:'error',why:'login'});this.pendingLots.set({state:'error',why:'login'});this.next.set(null);this.more.set(false);this.moreError.set(''); }, this.destroy); }
  readonly releaseUI=inject(COMMERCE_RELEASE_UI);
  pendingLots=signal<Load<PendingPointsLot[]>>({state:'loading'});pendingHasMore=signal(false);
  private api = inject(PointsService);
  readonly labels = POINTS_TYPE_LABELS;
  readonly rewardLabels = POINTS_REWARD_LABELS;
  summary = signal<Load<PointsSummary>>({ state: 'loading' });
  expiring = signal<Load<ExpiringLot[]>>({ state: 'loading' });
  history = signal<Load<PointsTransaction[]>>({ state: 'loading' });
  next = signal<string | null>(null);
  more = signal(false);
  moreError = signal('');

  ngOnInit() {
    this.refresh();
  }
  refresh() {
    const refreshId=++this.refreshId;this.next.set(null);this.more.set(false);this.moreError.set('');
    this.summary.set({ state: 'loading' });
    this.expiring.set({ state: 'loading' });
    this.history.set({ state: 'loading' });
    if(this.releaseUI){this.pendingLots.set({state:'loading'});this.pendingHasMore.set(false);this.api.pending().pipe(takeUntilDestroyed(this.destroy)).subscribe({next:r=>{if(refreshId!==this.refreshId)return;this.pendingLots.set({state:'ok',data:r.items});this.pendingHasMore.set(r.hasMore);},error:e=>{if(refreshId===this.refreshId)this.pendingLots.set({state:'error',why:pointsFailure(e)});}});}
    this.api.summary().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (data) => {if(refreshId===this.refreshId)this.summary.set({ state: 'ok', data });},
      error: (e) => {if(refreshId===this.refreshId)this.summary.set({ state: 'error', why: pointsFailure(e) });},
    });
    this.api.expiring(30).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => {if(refreshId===this.refreshId)this.expiring.set({ state: 'ok', data: r.items });},
      error: (e) => {if(refreshId===this.refreshId)this.expiring.set({ state: 'error', why: pointsFailure(e) });},
    });
    this.api.transactions().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => {
        if(refreshId!==this.refreshId)return;
        this.history.set({ state: 'ok', data: r.items });
        this.next.set(r.nextCursor);
      },
      error: (e) => {if(refreshId===this.refreshId)this.history.set({ state: 'error', why: pointsFailure(e) });},
    });
  }
  loadMore() {
    const refreshId=this.refreshId;
    const cursor = this.next();
    const current = this.history();
    if (!cursor || current.state !== 'ok' || this.more()) return;
    this.more.set(true);
    this.moreError.set('');
    this.api.transactions(cursor).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => {
        if(refreshId!==this.refreshId)return;
        const seen = new Set(current.data.map((t) => t.id));
        this.history.set({
          state: 'ok',
          data: [...current.data, ...r.items.filter((t) => !seen.has(t.id))],
        });
        this.next.set(r.nextCursor);
        this.more.set(false);
      },
      error: () => {
        if(refreshId!==this.refreshId)return;
        this.moreError.set('無法載入更多紀錄，請稍後再試。');
        this.more.set(false);
      },
    });
  }
  message(why: PointsFailure) {
    return why === 'disabled'
      ? '點數功能尚未開放。'
      : why === 'login'
        ? '登入已逾時，請重新登入。'
        : '點數資料暫時無法顯示，請稍後再試；這不代表您的點數為 0。';
  }
  change(t: PointsTransaction) {
    if (t.type === 'earn') return `+${t.pendingDelta.toLocaleString('zh-TW')} 待生效`;
    if (t.type === 'activate') return `${t.availableDelta.toLocaleString('zh-TW')} 點轉為可使用`;
    const signed=(n:number)=>(n>0?'+':'')+n.toLocaleString('zh-TW');
    return [t.pendingDelta?`待生效 ${signed(t.pendingDelta)} 點`:'',t.availableDelta?`可使用 ${signed(t.availableDelta)} 點`:'',t.debtDelta?`待補點數 ${signed(t.debtDelta)} 點`:''].filter(Boolean).join('；')||'無餘額變動';
  }
}
