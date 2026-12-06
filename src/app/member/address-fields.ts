import { Component, input, output, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RecipientAddress } from './member-api';
import { ADDRESS_DATA_VERSION, TAIWAN_POSTAL_AREAS } from './taiwan-postal-areas';

// The source contains three special postal areas which are not county/town addresses.
export const RECIPIENT_AREAS = TAIWAN_POSTAL_AREAS.filter(
  (x) => x.district && !['東沙群島', '南沙群島'].includes(x.district),
);

export const emptyAddress = (): RecipientAddress => ({
  recipientName: '',
  phone: '',
  county: '',
  district: '',
  detail: '',
  postalCode: '',
  dataVersion: ADDRESS_DATA_VERSION,
});
export const phoneValid = (phone: string) =>
  /^(09\d{8}|0[2-8]\d{7,8}(?:#\d{1,6})?)$/.test(phone.replace(/[\s()-]/g, ''));
export function addressErrors(a: RecipientAddress): string[] {
  const errors: string[] = [];
  if (!a.recipientName.trim() || a.recipientName.trim().length > 50)
    errors.push('收件人姓名請填寫 1～50 字。');
  if (!phoneValid(a.phone)) errors.push('請輸入有效的台灣手機或市話。');
  const area = RECIPIENT_AREAS.find((x) => x.county === a.county && x.district === a.district);
  if (!area || area.postalCode !== a.postalCode) errors.push('請重新選擇有效的縣市與鄉鎮市區。');
  if (a.dataVersion !== ADDRESS_DATA_VERSION) errors.push('地址資料版本已變更，請重新選擇行政區。');
  if (a.detail.trim().length < 3 || a.detail.trim().length > 150 || /[\x00-\x1f<>]/.test(a.detail))
    errors.push('詳細地址請填寫 3～150 字，不可包含控制字元或標籤。');
  return errors;
}
export const fullAddress = (a: RecipientAddress) =>
  a.postalCode + ' ' + a.county + a.district + a.detail.trim();
@Component({
  selector: 'app-address-fields',
  imports: [FormsModule],
  template: ` <div class="fields">
      <label
        ><span class="field-label">收件人姓名<span class="req" aria-hidden="true">*</span></span><input
          autocomplete="shipping name"
          maxlength="50"
          [ngModel]="current().recipientName"
          (ngModelChange)="change('recipientName', $event)"
          required
      /></label>
      <label
        ><span class="field-label">收件人電話<span class="req" aria-hidden="true">*</span></span><input
          type="tel"
          autocomplete="shipping tel"
          maxlength="24"
          [ngModel]="current().phone"
          (ngModelChange)="change('phone', $event)"
          required
          [attr.aria-invalid]="attempted() && !phoneOk() ? 'true' : null"
      /></label>
      <label
        ><span class="field-label">縣市<span class="req" aria-hidden="true">*</span></span><select
          aria-label="縣市"
          autocomplete="shipping address-level1"
          [ngModel]="current().county"
          (ngModelChange)="countyChanged($event)"
          required
        >
          <option value="">請選擇縣市</option>
          @for (c of counties; track c) {
            <option [value]="c">{{ c }}</option>
          }
        </select></label
      >
      <label
        ><span class="field-label">鄉鎮市區<span class="req" aria-hidden="true">*</span></span><select
          aria-label="鄉鎮市區"
          autocomplete="shipping address-level2"
          [ngModel]="current().district"
          (ngModelChange)="districtChanged($event)"
          [disabled]="!current().county"
          required
        >
          <option value="">請選擇鄉鎮市區</option>
          @for (d of districts(); track d.district) {
            <option [value]="d.district">{{ d.district }}</option>
          }
        </select></label
      >
      <label
        >郵遞區號（三碼）<input
          [value]="current().postalCode"
          readonly
          aria-describedby="postal-help"
      /></label>
      <label class="wide"
        ><span class="field-label">詳細地址<span class="req" aria-hidden="true">*</span></span><input
          autocomplete="shipping street-address"
          maxlength="150"
          [ngModel]="current().detail"
          (ngModelChange)="change('detail', $event)"
          placeholder="道路、門牌、樓層或村里地址"
          minlength="3"
          required
          [attr.aria-invalid]="attempted() && current().detail.trim().length < 3 ? 'true' : null"
      /></label>
    </div>
    <p id="postal-help" class="hint">
      選擇縣市與鄉鎮市區後，系統會自動填入三碼郵遞區號。
    </p>`,
  styles: [
    `
      .fields {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 16px;
      }
      .wide {
        grid-column: 1/-1;
      }
      label {
        display: grid;
        gap: 8px;
      }
      input,
      select {
        box-sizing: border-box;
        width: 100%;
        min-height: 44px;
        padding: 10px;
        border: 1px solid #a9b4ab;
        border-radius: 6px;
        font: inherit;
        background: white;
      }
      input:focus-visible,
      select:focus-visible {
        outline: 3px solid #78907a;
        outline-offset: 2px;
      }
      .hint {
        font-size: 0.85rem;
        color: #59665e;
        line-height: 1.6;
      }
      @media (max-width: 600px) {
        .fields {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class AddressFields {
  value = input.required<RecipientAddress>();
  /**
   * The latest value, including edits not yet passed back by the page. Browser autofill fills several fields in one
   * go; building each change on `value()` alone would let the next field overwrite the one just filled (the page has
   * not sent the new value back yet). Resets to the page's value whenever it changes.
   */
  readonly current = linkedSignal(() => this.value());
  valueChange = output<RecipientAddress>();
  /** Set by the page after a failed submit: wrong phone / short address are then marked on the field. */
  attempted = input(false);
  phoneOk() { return phoneValid(this.current().phone); }
  readonly version = ADDRESS_DATA_VERSION;
  readonly counties = [...new Set(RECIPIENT_AREAS.map((x) => x.county))];
  districts() {
    return RECIPIENT_AREAS.filter((x) => x.county === this.current().county);
  }
  change(key: keyof RecipientAddress, value: string) {
    this.push({ ...this.current(), [key]: value });
  }
  private push(next: RecipientAddress) {
    this.current.set(next);
    this.valueChange.emit(next);
  }
  countyChanged(county: string) {
    this.push({
      ...this.current(),
      county,
      district: '',
      postalCode: '',
      dataVersion: ADDRESS_DATA_VERSION,
    });
  }
  districtChanged(district: string) {
    const area = this.districts().find((x) => x.district === district);
    this.push({
      ...this.current(),
      district,
      postalCode: area?.postalCode || '',
      dataVersion: ADDRESS_DATA_VERSION,
    });
  }
}
