import { DestroyRef } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, ElementRef, inject, OnInit } from '@angular/core';
import { focusFirstInvalid } from '../shared/form-guard';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../services/auth';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
import { CartService } from '../services/cart';
import { MemberApi, RecipientAddress } from '../member/member-api';
import { AddressFields, emptyAddress, addressErrors, fullAddress } from '../member/address-fields';
import { EMAIL_MAX_LENGTH, normalizeEmail } from '../services/email-policy';
import { DecimalPipe } from '@angular/common';

@Component({
  selector: 'app-checkout',
  imports: [FormsModule, AddressFields, DecimalPipe],
  templateUrl: './checkout.html',
  styleUrl: './checkout.css',
})
export class Checkout implements OnInit {
  private readonly dialog = dialogs;
  readonly emailMaxLength = EMAIL_MAX_LENGTH;
  private destroyRef = inject(DestroyRef);
  submitting = false;
  private requestKey = crypto.randomUUID();

  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private router = inject(Router);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** True after a failed submit: wrong values are then marked on their fields. */
  attempted = false;
  cartService = inject(CartService);
  readonly memberApi = inject(MemberApi);
  addresses: RecipientAddress[] = [];
  address = emptyAddress();
  addressTouched = false;
  selectedAddressId = '';
  addressMessage = '';
  addressError = '';
  saveToBook = false;
  savingAddress = false;
  pendingAddressKey: string | null = null;
  private addressSaveKey = crypto.randomUUID();
  private contactTouched = new Set<string>();

  receiverName = '';
  receiverPhone = '';
  receiverEmail = '';
  receiverAddress = '';
  paymentMethod: 'bank_transfer' | 'cash_on_delivery' = 'bank_transfer';

  ngOnInit() {
    const user = this.authService.getUser();

    if (user) {
      this.receiverName = user.name || '';
      this.receiverEmail = user.email || '';
      this.receiverPhone = user.phone || user.mobile || '';
      this.address = {
        ...this.address,
        recipientName: this.receiverName,
        phone: this.receiverPhone,
      };
    } else {
      this.router.navigate(['/login'], { queryParams: { returnUrl: '/checkout' } });
      return;
    }

    const initialContact = {
      name: this.receiverName,
      phone: this.receiverPhone,
      email: this.receiverEmail,
    };

    this.http
      .get<any>(`${environment.apiUrl}/user`, { withCredentials: true })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (userData) => {
          if (
            !this.addressTouched &&
            !this.contactTouched.has('name') &&
            this.receiverName === initialContact.name
          )
            this.receiverName = userData.name || this.receiverName;
          if (
            !this.addressTouched &&
            !this.contactTouched.has('phone') &&
            this.receiverPhone === initialContact.phone
          )
            this.receiverPhone = userData.phone || this.receiverPhone;
          if (!this.contactTouched.has('email') && this.receiverEmail === initialContact.email)
            this.receiverEmail = userData.email || this.receiverEmail;
          if (!this.addressTouched)
            this.address = {
              ...this.address,
              recipientName: this.receiverName,
              phone: this.receiverPhone,
            };
        },
        error: () => {
          // 讀取會員資料失敗時不影響結帳流程
        },
      });
    if (this.memberApi.features.addresses)
      this.memberApi
        .addresses()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (rows) => {
            this.addresses = rows;
            const defaultAddress = rows.find((a) => a.isDefault);
            if (!this.addressTouched && defaultAddress) this.useAddress(String(defaultAddress.id));
          },
          error: () => (this.addressMessage = '地址簿讀取失敗，請自行填寫本次收件資料。'),
        });
  }

  emailEdited(value: string) {
    this.contactTouched.add('email');
    this.receiverEmail = value;
  }
  addressEdited(value: RecipientAddress) {
    this.addressTouched = true;
    this.address = { ...value };
    this.selectedAddressId = '';
    this.syncAddress();
  }
  private syncAddress() {
    this.receiverName = this.address.recipientName;
    this.receiverPhone = this.address.phone;
    this.receiverAddress = fullAddress(this.address);
  }
  useAddress(id: string) {
    this.addressTouched = true;
    const selected = this.addresses.find((a) => String(a.id) === id);
    if (selected && !addressErrors(selected).length) {
      this.address = { ...selected };
      this.selectedAddressId = id;
      this.addressError = '';
      this.syncAddress();
    } else if (!id) {
      this.selectedAddressId = ''; // Keep this order's edits when switching to manual input.
    } else this.addressError = '此地址資料或版本無效，請重新選擇行政區並核對。';
  }
  saveCurrentAddress() {
    if (!this.saveToBook || this.savingAddress || this.pendingAddressKey) return;
    this.addressError = addressErrors(this.address).join(' ');
    if (this.addressError) return;
    this.savingAddress = true;
    const { id, version, isDefault, ...copy } = this.address;
    this.memberApi
      .saveAddress(copy, this.addressSaveKey)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.savingAddress = false;
          this.saveToBook = false;
          this.addressSaveKey = crypto.randomUUID();
          this.addressMessage = '已另存為常用地址；本次訂單收件資料獨立保存。';
        },
        error: (e) => {
          this.savingAddress = false;
          if (!e.status || e.status >= 500) this.pendingAddressKey = this.addressSaveKey;
          this.addressError = '地址未確認儲存成功，不會自動重試；您仍可完成訂單。';
        },
      });
  }
  resolveAddressSave() {
    if (!this.pendingAddressKey || this.savingAddress) return;
    this.savingAddress = true;
    this.memberApi
      .addressRequest(this.pendingAddressKey)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.savingAddress = false;
          this.pendingAddressKey = null;
          if (r.status === 'committed') {
            this.saveToBook = false;
            this.addressSaveKey = crypto.randomUUID();
            this.addressMessage = '已確認常用地址儲存結果。';
          } else this.addressMessage = '尚無已提交紀錄，您可明確重試同一請求碼，不會自動另存。';
        },
        error: () => {
          this.savingAddress = false;
          this.addressError = '仍未確認儲存結果，請稍後查詢。';
        },
      });
  }

  createOrder() {
    if(this.cartService.loading?.() || this.cartService.busy?.() || this.cartService.error?.()){ void this.dialog.alert('請先返回購物車確認商品及金額'); return; }
    if (this.submitting) return;

    const user = this.authService.getUser();

    if (!user) {
      void this.dialog.alert('請先登入');
      return;
    }

    this.addressError = addressErrors(this.address).join(' ');
    if (this.addressError) { this.attempted = true; void focusFirstInvalid(this.host.nativeElement, true); return; }
    const email = normalizeEmail(this.receiverEmail);
    if (!email) {
      this.addressError = '請填寫有效的收件 Email（最多 254 字元）。';
      this.attempted = true;
      void focusFirstInvalid(this.host.nativeElement, true);
      this.host.nativeElement.querySelector<HTMLElement>('#receiverEmail')?.focus();
      return;
    }
    this.receiverEmail = email;
    this.syncAddress();

    if (!this.receiverName || !this.receiverPhone || !this.receiverAddress) {
      void this.dialog.alert('請填寫完整收件資料');
      return;
    }

    const orderData = {
      payment_method: this.paymentMethod,
      receiver_name: this.receiverName,
      receiver_phone: this.receiverPhone,
      receiver_address: this.receiverAddress,
      receiver_email: this.receiverEmail || null,
      ...(this.memberApi.features.orderSnapshots
        ? {
            county: this.address.county,
            district: this.address.district,
            postalCode: this.address.postalCode,
            addressDetail: this.address.detail,
            dataVersion: this.address.dataVersion,
          }
        : {}),
    };

    this.submitting = true;
    this.http
      .post<any>(`${environment.apiUrl}/orders`, orderData, {
        headers: { 'Idempotency-Key': this.requestKey },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          console.log('訂單建立成功', res);

          // 清除前端購物車
          this.cartService.clearCart();

          // 把訂單資料帶到付款頁
          if (orderData.payment_method === 'cash_on_delivery') {
            this.router.navigate(['/orders']);
            return;
          }
          this.router.navigate(['/payment', res.order_id]);
        },

        error: (err) => {
          this.submitting = false;
          if (err.status >= 400 && err.status < 500) this.requestKey = crypto.randomUUID();

          console.error('建立訂單失敗', err);

          void this.dialog.alert(err.error?.message || '建立訂單失敗');
        },
      });
  }
}
