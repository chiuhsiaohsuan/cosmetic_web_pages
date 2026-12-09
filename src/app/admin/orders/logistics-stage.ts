import { Order } from '../../services/order';

/** Where a 綠界物流 order is, for the order page's step bar and the order list. */
export type LogisticsStage = 'unpaid' | 'book' | 'dropoff' | 'transit' | 'arrived' | 'done' | 'problem' | 'store_closed' | 'cancelled';

export function logisticsStage(o: Order): LogisticsStage | null {
  const l = o.logistics;
  if (!l) return null;
  if (o.order_status === '已取消') return 'cancelled';
  if (l.needsNewStore) return 'store_closed';
  if (l.statusKind === 'problem' || l.statusKind === 'returned') return 'problem';
  const s = o.shipments?.[0];
  if (l.statusKind === 'delivered' || s?.logistics_status === '已送達') return 'done';
  if (s?.shipped_at) return l.statusKind === 'arriving' && l.storePickup ? 'arrived' : 'transit';
  if (l.booked) return 'dropoff';
  const paid = o.payment_status === '已付款' || o.payment_method === 'cash_on_delivery' || o.payment_method === 'points';
  return paid ? 'book' : 'unpaid';
}

/** Short label for the order list ('' = nothing to add to the order status). */
export function logisticsStageLabel(o: Order): string {
  const stage = logisticsStage(o), store = !!o.logistics?.storePickup;
  switch (stage) {
    case 'book': return '待建立物流單';
    case 'dropoff': return store ? '待寄件（超商）' : '待交寄';
    case 'transit': return '運送中';
    case 'arrived': return '已到店，待取件';
    case 'done': return store ? '已取件' : '已送達';
    case 'problem': return '物流異常';
    case 'store_closed': return '門市關轉';
    default: return '';
  }
}
