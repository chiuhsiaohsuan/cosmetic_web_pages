import { Component, input } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { CVS_STORES, EcpayPayment } from '../services/ecpay-payment';

/** 訂單明細 › 付款: the ATM account or 超商代碼 the member pays to (taken from the payment page), with the amount and deadline. */
@Component({
  selector: 'app-pay-number',
  imports: [DatePipe, DecimalPipe],
  template: `
    @let n = info();
    <div class="pay-info" role="group" [attr.aria-label]="n.method === 'ATM' ? 'ATM 轉帳繳費資訊' : '超商代碼繳費資訊'">
      <h4 class="pay-sub">{{ n.method === 'ATM' ? 'ATM 轉帳繳費資訊' : '超商代碼繳費資訊' }}</h4>
      <dl class="detail-summary">
        @if (n.method === 'ATM') {
          <div><dt>銀行代碼</dt><dd class="pay-code">{{ n.bankCode }}</dd></div>
          <div><dt>轉帳帳號</dt><dd class="pay-code">{{ n.vAccount }}</dd></div>
        } @else {
          <div class="wide"><dt>繳費代碼</dt><dd class="pay-code">{{ n.paymentNo }}</dd></div>
        }
        <div><dt>繳費金額</dt><dd>NT$ {{ n.amount | number:'1.0-0' }}</dd></div>
        @if (n.expireAt) { <div><dt>繳費期限</dt><dd>{{ n.expireAt | date:'yyyy/MM/dd HH:mm':'+0800' }} 前</dd></div> }
      </dl>
      <p class="hint">{{ n.method === 'ATM' ? '請以網路銀行或 ATM 轉帳到上方帳號，金額須完全相同。' : '請到 ' + cvsStores + ' 的多媒體機輸入代碼列印繳費單，再到櫃檯繳費。' }}繳費後系統會自動確認，不需要回報。</p>
    </div>
  `,
  styleUrls: ['./order-parts.css'],
  styles: `
    .pay-info{margin:0;padding:16px 18px;border:1px solid #ead9b0;border-radius:12px;background:#fffaf0}
    .pay-sub{margin:4px 0 0;font-size:15px;font-weight:600}
    .pay-code{font-size:1.15em;font-weight:600;letter-spacing:.06em;font-variant-numeric:tabular-nums;user-select:all}
  `,
})
export class PayNumber {
  readonly info = input.required<EcpayPayment>();
  readonly cvsStores = CVS_STORES;
}
