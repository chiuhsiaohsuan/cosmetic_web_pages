import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AdminIcon } from './admin-icon';
import { COMMERCE_RELEASE_UI } from '../commerce/commerce-features';
import { POINTS_MALL_SHIPPING_UI } from '../services/points-mall-shipping';
import { POINTS_MALL_REFUND_CASES_UI } from '../services/points-mall-refund-cases';
@Component({
  selector: 'app-admin-readiness',
  imports: [RouterLink, AdminIcon],
  templateUrl: './admin-readiness.html',
  styleUrl: './admin-readiness.css',
})
export class AdminReadiness {
  readonly releaseUI = inject(COMMERCE_RELEASE_UI);
  readonly shippingUI = inject(POINTS_MALL_SHIPPING_UI);
  readonly refundCasesUI = inject(POINTS_MALL_REFUND_CASES_UI);
}
