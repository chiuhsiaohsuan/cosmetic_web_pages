import policy from '../../../shared/member-order-categories.json';
import { Order } from '../services/order';
export type OrderCategory =
  | 'all'
  | 'awaiting_payment'
  | 'awaiting_shipment'
  | 'shipped'
  | 'completed'
  | 'cancelled'
  | 'after_sales';
export const ORDER_CATEGORIES = policy.categories as { id: OrderCategory; label: string }[];
export function categoryFor(order: Order): string {
  const method = order.payment_method ?? 'bank_transfer';
  return (
    policy.rules.find(
      (r) =>
        r.orderStatuses.includes(order.order_status) &&
        (!r.paymentMethods || r.paymentMethods.includes(method)) &&
        (!r.paymentStatuses || r.paymentStatuses.includes(order.payment_status)),
    )?.category ?? 'other'
  );
}
