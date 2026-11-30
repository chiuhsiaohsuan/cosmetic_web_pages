import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
export interface SkuOffer {
  offerId: string;
  skuId: string;
  familyId: string;
  name: string;
  label: string;
  code: string;
  offerVersion: string | null;
  pointsEach: number | null;
  perOrderLimit: number | null;
  status: string;
  inStock: boolean;
  catalogVisibility: string;
  productKind: string;
  imageUrl: string | null;
  memberLimitUnit: string | null;
  perMemberLimit: number | null;
  memberLimitScope: string | null;
  startsAt: string | null;
  endsAt: string | null;
  shippingMode: string;
}
export interface PointsConfirmation {
  skuId: string;
  quantity: number;
  addressId: string;
  addressVersion: string;
  expectedOfferVersion: string;
  confirmationToken?: string;
}
export interface PointsQuote {
  item: SkuOffer;
  quantity: number;
  pointsRequired: number;
  available: number;
  estimatedRemaining: number;
  blockers: string[];
  confirmationToken: string | null;
  submissionEnabled: false;
}
export interface OfferPage {
  items: { familyId: string; name: string; skus: SkuOffer[] }[];
  nextCursor: string | null;
  submissionEnabled: false;
}
@Injectable({ providedIn: 'root' })
export class SkuPointsApi {
  private http = inject(HttpClient);
  private base = environment.apiUrl + '/v2';
  capabilities() {
    return this.http.get<{
      readEnabled: boolean;
      offerWriteEnabled: boolean;
      lookupEnabled: boolean;
      submissionEnabled: false;
    }>(this.base + '/points-mall/capabilities');
  }
  list(admin = false) {
    return this.http.get<OfferPage>(
      this.base + (admin ? '/admin/points/sku-offers' : '/points-mall/families'),
    );
  }
  preview(body: PointsConfirmation) {
    return this.http.post<PointsQuote>(this.base + '/member/points/sku-quote', body);
  }
  lookup(key: string) {
    return this.http.get<any>(
      this.base + '/member/points/sku-redemptions/by-request/' + encodeURIComponent(key),
    );
  }
  // Deliberately no redemption execution method. Original and v2 formal POST remain sealed.
}
