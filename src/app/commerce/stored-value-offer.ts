import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { MoneyPipe } from '../shared/money.pipe';
import { AuthService } from '../services/auth';
import { PublicStoredValuePlan, StoredValueApi } from '../services/stored-value';

/**
 * 儲值優惠 on the treatment pages (療程列表 / 療程詳情): the plans on sale today, for visitors too, and the member's
 * balance. Top-ups themselves happen on 我的儲值金 (the member guard sends visitors to 登入 first, then back there).
 * Nothing is shown when no plan is on sale or the API cannot be read.
 */
@Component({
  selector: 'app-stored-value-offer',
  imports: [RouterLink, MoneyPipe],
  template: `
    @if (plans().length) {
      <section class="sv-offer" [class.compact]="compact()" aria-labelledby="sv-offer-title">
        <div class="sv-offer-head">
          <h2 id="sv-offer-title">儲值享優惠</h2>
          <p>儲值金可用於支付療程費用。</p>
        </div>
        <ul class="sv-offer-plans">
          @for (p of plans(); track p.id) {
            <li>
              <strong>{{ p.name }}</strong>
              <span><span class="nw">儲值 NT$ {{ p.payAmount | money }}</span>，<span class="nw">可用 NT$ {{ p.payAmount + p.bonusAmount | money }}</span>@if (p.bonusAmount) {<span class="nw">（含加贈 NT$ {{ p.bonusAmount | money }}）</span>}</span>
              @if (p.endDate) { <small>優惠至 {{ day(p.endDate) }}</small> }
            </li>
          }
        </ul>
        <div class="sv-offer-foot">
          @if (balance(); as b) { <p class="sv-offer-balance">您的儲值金餘額 NT$ {{ b | money }}，結帳時可勾選使用。</p> }
          <a class="sv-offer-go" routerLink="/member/stored-value">前往儲值<span aria-hidden="true"> →</span></a>
        </div>
      </section>
    }
  `,
  styles: [`
    .sv-offer { display: grid; gap: 16px; max-width: 1200px; margin: 0 auto 28px; padding: 20px 24px; border: 1px solid #d9e3d5; border-radius: 12px; background: #f1f5ee; color: #2f4a37; box-sizing: border-box; }
    .sv-offer-head h2 { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
    .sv-offer-head p { margin: 0; color: #5f6f61; font-size: 14px; }
    .sv-offer-plans { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
    .sv-offer-plans li { display: grid; align-content: start; gap: 4px; padding: 14px 16px; border: 1px solid #d9e3d5; border-radius: 10px; background: #fff; }
    .sv-offer-plans strong { font-size: 15px; font-weight: 600; }
    .sv-offer-plans span { font-size: 14px; line-height: 1.6; }
    .sv-offer-plans small { color: #a8553b; font-size: 13px; }
    .sv-offer-plans .nw { white-space: nowrap; }
    :host(.care-sv-offer) { display: block; margin-top: 32px; }
    :host(.care-sv-offer) .sv-offer { margin-bottom: 0; }
    .sv-offer-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 20px; }
    .sv-offer-balance { margin: 0; font-size: 14px; }
    .sv-offer-go { margin-left: auto; padding-bottom: 2px; border-bottom: 1px solid currentColor; color: #2f4a37; font-size: 14px; font-weight: 600; text-decoration: none; white-space: nowrap; }
    .sv-offer-go:hover { color: #31533c; }
    .sv-offer-go:focus-visible { outline: 2px solid #31533c; outline-offset: 3px; }
    .sv-offer.compact { margin: 22px 0 0; padding: 16px 20px; gap: 12px; }
    .sv-offer.compact .sv-offer-head h2 { font-size: 16px; }
    .sv-offer.compact .sv-offer-plans { grid-template-columns: 1fr; gap: 8px; }
    .sv-offer.compact .sv-offer-plans li { padding: 10px 14px; }
    @media (max-width: 640px) {
      .sv-offer { padding: 16px; }
      .sv-offer-foot { flex-direction: column; align-items: center; text-align: center; }
      .sv-offer-go { margin-left: 0; }
    }
  `],
})
export class StoredValueOffer implements OnInit {
  /** 療程詳情: the narrow column beside the photo. */
  readonly compact = input(false);
  readonly plans = signal<PublicStoredValuePlan[]>([]);
  readonly balance = signal<number | null>(null);
  private api = inject(StoredValueApi);
  private auth = inject(AuthService);
  private destroyRef = inject(DestroyRef);
  private balanceAsked = false;

  ngOnInit() {
    this.api.publicPlans().then((r) => this.plans.set(r.items ?? [])).catch(() => this.plans.set([]));
    // The page restores the session itself; follow it instead of asking /api/me again.
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((on) => {
      if (!on) { this.balance.set(null); this.balanceAsked = false; return; }
      if (this.balanceAsked || this.auth.getUser()?.role !== 'member') return;
      this.balanceAsked = true;
      this.api.view().then((v) => this.balance.set(v.available && (v.total ?? 0) > 0 ? v.total! : null)).catch(() => this.balance.set(null));
    });
  }
  day(d: string) { return d.replaceAll('-', '/'); }
}
