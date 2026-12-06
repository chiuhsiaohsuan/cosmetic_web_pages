import { Pipe, PipeTransform } from '@angular/core';

/**
 * 金額顯示: whole dollars with thousands separators ('7760.00' → '7,760'). The API keeps two decimals,
 * but every price on the site is a whole number, so the cents are never shown.
 * Anything that is not a number (null, '', text) is shown as it is.
 */
@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  transform(value: string | number | null | undefined): string {
    if (value === null || value === undefined || value === '') return '';
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : String(value);
  }
}
