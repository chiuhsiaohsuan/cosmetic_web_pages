import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { GuestCheckoutService, guestError } from '../services/guest-checkout';

/** 訪客結帳: /guest-order?t=… from the order e-mail signs this browser in as the guest buyer and opens the orders. */
@Component({
  selector: 'app-guest-order-access',
  imports: [RouterLink],
  template: `
    <section class="guest-access">
      @if (error()) {
        <h1>無法開啟訂單</h1>
        <p role="alert">{{ error() }}</p>
        <p>如需協助，請聯絡客服並提供訂單編號。</p>
        <a routerLink="/">回到首頁</a>
      } @else {
        <p role="status">正在開啟您的訂單…</p>
      }
    </section>
  `,
  styles: [`.guest-access{max-width:560px;margin:72px auto;padding:0 16px;text-align:center;line-height:1.8}.guest-access h1{font-size:22px;font-weight:500}.guest-access a{color:#2f5a3f}`],
})
export class GuestOrderAccess {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private guest = inject(GuestCheckoutService);
  error = signal('');
  async ngOnInit() {
    const token = this.route.snapshot.queryParamMap.get('t') || '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      this.error.set('訂單連結不完整，請從確認信重新開啟。');
      return;
    }
    try {
      await this.guest.access(token);
      const orderId = this.route.snapshot.queryParamMap.get('o') || '';
      void this.router.navigate(['/orders'], { replaceUrl: true, ...(/^[1-9][0-9]{0,18}$/.test(orderId) ? { queryParams: { orderId } } : {}) });
    } catch (e) {
      this.error.set(guestError(e, '訂單連結不正確或已失效。'));
    }
  }
}
