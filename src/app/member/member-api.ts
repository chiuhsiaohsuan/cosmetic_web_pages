import { Injectable, InjectionToken, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { throwError } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

// Enable each capability only after the corresponding authenticated backend is deployed.
// Tests replace this token and HttpClient; production never falls back to fake persistence.
export const MEMBER_FEATURES = new InjectionToken('MEMBER_FEATURES', {
  providedIn: 'root',
  factory: () => ({ profile: false, addresses: false, emailChange: false, orderSnapshots: false }),
});
export interface RecipientAddress {
  id?: number;
  version?: number;
  isDefault?: boolean;
  recipientName: string;
  phone: string;
  county: string;
  district: string;
  detail: string;
  postalCode: string;
  dataVersion: string;
}
/** 常用超商取貨門市 (schema 073): a store picked on the 綠界 map, with the pickup name and mobile. */
export interface StoreAddress {
  id?: string;
  version?: number;
  recipientName: string;
  phone: string;
  service: 'UNIMARTC2C' | 'FAMIC2C' | 'HILIFEC2C';
  storeId: string;
  storeName: string;
  storeAddress: string;
}
export interface EmailChallenge {
  challengeId: string;
  expiresAt: string;
  resendAt: string;
  deliveryStatus?: 'sent' | 'uncertain' | 'suppressed';
}
@Injectable({ providedIn: 'root' })
export class MemberApi {
  readonly features = inject(MEMBER_FEATURES);
  private http = inject(HttpClient);
  private url = environment.apiUrl + '/member';
  private unavailable() {
    return throwError(() => ({ status: 503, error: { code: 'NOT_AVAILABLE' } }));
  }
  profile(name: string, phone: string, birthday?: string | null) {
    return this.features.profile
      ? this.http.patch<{ name: string; phone: string; birthday?: string | null }>(
          this.url + '/profile',
          birthday === undefined ? { name, phone } : { name, phone, birthday },
          { withCredentials: true },
        )
      : this.unavailable();
  }
  /** 基本資料 as stored, including the birthday (which the login session does not carry). */
  readProfile() {
    return this.features.profile
      ? this.http.get<{ name: string; phone: string; birthday: string | null; memberNo?: string | null }>(this.url + '/profile', { withCredentials: true })
      : this.unavailable();
  }
  addresses() {
    return this.features.addresses
      ? this.http.get<RecipientAddress[]>(this.url + '/addresses', { withCredentials: true })
      : this.unavailable();
  }
  saveAddress(address: RecipientAddress, requestKey = crypto.randomUUID()) {
    if (!this.features.addresses) return this.unavailable();
    const { id, version, isDefault, ...fields } = address;
    return address.id
      ? this.http.put<RecipientAddress>(
          this.url + '/addresses/' + address.id,
          { ...fields, expectedVersion: version },
          {
            withCredentials: true,
          },
        )
      : this.http.post<RecipientAddress>(this.url + '/addresses', fields, {
          withCredentials: true,
          headers: { 'Idempotency-Key': requestKey },
        });
  }
  addressRequest(key: string) {
    return this.features.addresses
      ? this.http.get<{ status: 'committed' | 'not_found'; address?: RecipientAddress }>(
          this.url + '/addresses/by-request/' + encodeURIComponent(key),
          { withCredentials: true },
        )
      : this.unavailable();
  }
  deleteAddress(address: RecipientAddress) {
    return this.features.addresses
      ? this.http.delete(this.url + '/addresses/' + address.id, {
          body: { expectedVersion: address.version },
          withCredentials: true,
        })
      : this.unavailable();
  }
  setDefault(address: RecipientAddress) {
    return this.features.addresses
      ? this.http.put(
          this.url + '/addresses/' + address.id + '/default',
          { expectedVersion: address.version },
          { withCredentials: true },
        )
      : this.unavailable();
  }
  storeAddresses() {
    return this.features.addresses
      ? this.http.get<StoreAddress[]>(this.url + '/store-addresses', { withCredentials: true })
      : this.unavailable();
  }
  saveStoreAddress(a: StoreAddress) {
    if (!this.features.addresses) return this.unavailable();
    const { id, version, ...fields } = a;
    return id
      ? this.http.put<StoreAddress>(this.url + '/store-addresses/' + id, { ...fields, expectedVersion: version }, { withCredentials: true })
      : this.http.post<StoreAddress>(this.url + '/store-addresses', fields, { withCredentials: true });
  }
  deleteStoreAddress(a: StoreAddress) {
    return this.features.addresses
      ? this.http.delete(this.url + '/store-addresses/' + a.id, { body: { expectedVersion: a.version }, withCredentials: true })
      : this.unavailable();
  }
  startEmail(newEmail: string, password: string) {
    return this.features.emailChange
      ? this.http.post<EmailChallenge>(
          this.url + '/email-change',
          { newEmail, password },
          { withCredentials: true },
        )
      : this.unavailable();
  }
  resendEmail(challengeId: string) {
    return this.features.emailChange
      ? this.http.post<EmailChallenge>(
          this.url + '/email-change/' + encodeURIComponent(challengeId) + '/resend',
          {},
          { withCredentials: true },
        )
      : this.unavailable();
  }
  verifyEmail(challengeId: string, code: string) {
    return this.features.emailChange
      ? this.http.post<{ verified: boolean; email: string; sessionInvalidated: boolean }>(
          this.url + '/email-change/' + encodeURIComponent(challengeId) + '/verify',
          { code },
          { withCredentials: true },
        )
      : this.unavailable();
  }
}
