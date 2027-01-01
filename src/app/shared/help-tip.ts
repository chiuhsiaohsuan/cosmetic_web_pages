import { Component, input, signal } from '@angular/core';

let next = 0;
/**
 * 「?」 icon beside a heading or an option: opens a short note (heading, one line per rule, then any projected link).
 * Put it in a `.help-row` (styles.css) with what it explains; the note takes the full width below.
 */
@Component({
  selector: 'app-help-tip',
  host: { '(keydown.escape)': 'open.set(false)' },
  template: `
    <button type="button" class="member-plain ask" (click)="open.set(!open())" [attr.aria-expanded]="open()" [attr.aria-controls]="open() ? id : null" [attr.aria-label]="heading() + '說明'" [attr.title]="heading() + '說明'">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.6" /><path d="M8.5 9.3a3.55 3.55 0 1 1 5.4 3c-1.25.8-1.9 1.45-1.9 2.5" /><circle class="dot" cx="12" cy="18" r="1.55" /></svg>
    </button>
    @if (open()) {
      <div class="rules" [id]="id" role="region" [attr.aria-label]="heading() + '說明'">
        <button type="button" class="member-plain shut" (click)="open.set(false)" aria-label="關閉說明">✕</button>
        <strong>{{ heading() }}</strong>
        <ul>@for (line of lines(); track line) { <li>{{ line }}</li> }</ul>
        <ng-content />
      </div>
    }
  `,
  styles: `
    :host { display: contents; }
    .ask { display: inline-grid; place-items: center; flex: none; width: 22px; height: 22px; min-width: 0; min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 50%;
      background: none; color: #31533c; cursor: pointer; position: relative; }
    .ask::after { content: ''; position: absolute; inset: -11px; }
    .ask svg { display: block; width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2.3; }
    .ask path { stroke-width: 2.7; }
    .ask .dot { fill: currentColor; stroke: none; }
    .ask:hover, .ask[aria-expanded='true'] { background: #dfeadd; }
    .rules { position: relative; order: 1; flex: 1 0 100%; width: 100%; box-sizing: border-box; margin: 4px 0; padding: 14px 44px 14px 16px; border: 1px solid #dfe5da; border-radius: 10px; background: #f8faf6;
      color: #3d4a3b; font-size: 14px; font-weight: 400; line-height: 1.7; text-align: left; }
    .rules ul { margin: 6px 0; padding-left: 20px; list-style: disc; }
    .rules li { display: list-item; margin: 2px 0; padding: 0; border: 0; }
    .shut { position: absolute; top: 8px; right: 8px; width: 30px; height: 30px; min-width: 0; min-height: 0; margin: 0; padding: 0; border: 0; background: none; color: #5d6a5b; cursor: pointer; }
  `,
})
export class HelpTip {
  readonly heading = input.required<string>();
  readonly lines = input.required<readonly string[]>();
  readonly id = 'help-tip-' + ++next;
  readonly open = signal(false);
}

/** The notes used in more than one place, or kept together so the wording stays the same as the rules. */
export const HELP = {
  points: [
    '購物依折扣後的實付金額累積點數，訂單完成後第 8 天生效，效期為生效日起 1 年。',
    '推薦好友、填寫問卷、商品評論等活動贈送的點數，發放後立即可用，12 個月內有效。',
    '「待生效」是已累積、但還不能使用的點數。',
  ],
  coupons: [
    '每筆訂單可使用一張優惠券或優惠代碼，可與行銷活動同時使用。',
    '會員優惠券須在使用期限內，並符合券上標示的條件與適用對象。',
    '訂單在付款前取消，優惠券會退回；付款後取消或退貨則不退回。',
  ],
  storedValue: [
    '儲值金可以支付療程費用，單堂與包堂都可以使用。',
    '儲值金不足時，會先扣儲值金，剩餘金額再以其他付款方式支付。',
    '每次使用時先扣本金，本金用完再扣贈送金。',
    '訂單在付款前取消，已使用的儲值金會退回；療程退款時，以儲值金支付的部分退回儲值金。',
  ],
  packages: [
    '包堂一次付清，付款確認後每次預約一堂，上一堂完成或取消後可預約下一堂。',
    '不限使用期限，堂數用完為止。',
    '申請退款時，已使用的堂數依包堂平均單價計算後扣除，退還其餘金額。',
  ],
} as const;
