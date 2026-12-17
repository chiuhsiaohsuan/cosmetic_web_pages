import { Pipe, PipeTransform } from '@angular/core';

/**
 * 訂單編號 (schema 071, e.g. 261217K7Q4M2) for an order the API sent. The API puts the number next to each order id
 * (order_id → order_no, orderId → orderNo, linkedOrderId → linkedOrderNo, an order row's id → order_no); an order
 * without one (before 071) shows as #id. `key` names the id field when it is not order_id / orderId / id.
 */
export function orderRef(o: any, key = ''): string {
  if (o == null || o === '') return '';
  if (typeof o !== 'object') return '#' + o;
  const k = key || ('order_id' in o ? 'order_id' : 'orderId' in o ? 'orderId' : 'id');
  const id = o[k];
  const no = k === 'id' ? (o.order_no ?? o.orderNo) : o[k.endsWith('_id') ? k.slice(0, -2) + 'no' : k.slice(0, -2) + 'No'];
  return no ? String(no) : id == null || id === '' ? '' : '#' + id;
}

/** The numbers of a list of order ids (orderIds → orderNos), optionally leaving one order out. */
export function orderRefs(o: any, key = 'orderIds', except?: string | number | null): string[] {
  const ids: unknown[] = Array.isArray(o?.[key]) ? o[key] : [];
  const nos: unknown[] = (Array.isArray(o?.[key.endsWith('_ids') ? key.slice(0, -3) + 'nos' : key.slice(0, -3) + 'Nos']) && o[key.endsWith('_ids') ? key.slice(0, -3) + 'nos' : key.slice(0, -3) + 'Nos']) || [];
  return ids.map((id, i) => ({ id, no: nos[i] }))
    .filter((x) => except == null || String(x.id) !== String(except))
    .map((x) => (x.no ? String(x.no) : '#' + x.id));
}

@Pipe({ name: 'orderNo' })
export class OrderNoPipe implements PipeTransform {
  transform(o: any, key = ''): string { return orderRef(o, key); }
}
