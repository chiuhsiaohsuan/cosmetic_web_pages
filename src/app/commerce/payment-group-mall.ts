import { firstValueFrom } from 'rxjs';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';

/**
 * 合併匯款 with a points-mall redemption: the redemption's shipping fee is part of the one transfer, but it is reported,
 * confirmed or rejected through the mall checkout's own commands (its review calendar and point debit stay as they
 * are). These helpers send those commands for the redemptions of a group, skip ones already in the target state (so a
 * retry is safe) and keep one request key per order and step for this page session, so an unclear result is replayed,
 * never doubled.
 */
export interface MallPart { orderId: string; amount: string }
const keys = new Map<string, string>();
const keyFor = (step: string, orderId: string) => {
  const k = step + ':' + orderId;
  if (!keys.has(k)) keys.set(k, crypto.randomUUID());
  return keys.get(k)!;
};

/**
 * Member: a 合併付款 group is cancelled as a whole. After its cash orders were cancelled (POST /commerce/orders/:id/cancel
 * returns the redemptions as mallCancels), cancel each redemption still awaiting its fee. Returns the ones that failed.
 */
export async function cancelMallParts(api: PointsMallCheckoutApi, orderIds: string[], reason: string) {
  const failed: string[] = [];
  for (const id of orderIds) {
    try {
      const o = await firstValueFrom(api.order(id));
      if (o.paymentState !== 'awaiting_payment' || !o.actions.includes('cancel')) continue;
      await firstValueFrom(api.write(false, 'cancel', { expectedState: 'awaiting_payment', reason }, keyFor('cancel', id), id));
      keys.delete('cancel:' + id);
    } catch { failed.push(id); }
  }
  return failed;
}
/** What the member is told when a redemption of the cancelled group could not be cancelled. */
export const mallCancelLeft = (ids: string[], r?: { mallOrderIds?: string[]; mallOrderNos?: (string | null)[] }) =>
  `訂單已取消，但兌換單 ${ids.map((x) => r?.mallOrderNos?.[r.mallOrderIds?.indexOf(x) ?? -1] || '#' + x).join('、')} 尚未取消，請到該兌換單頁面按「取消訂單」。`;

/** Member: report the shipping part of the transfer for each grouped redemption still awaiting payment. */
export async function submitMallShipping(api: PointsMallCheckoutApi, parts: MallPart[], transfer: { transferredAt: string; accountLast5: string }) {
  for (const p of parts) {
    const o = await firstValueFrom(api.order(p.orderId));
    if (o.paymentState !== 'awaiting_payment') continue;
    await firstValueFrom(api.write(false, 'submit', { expectedState: 'awaiting_payment', amount: o.shippingFee,
      transferredAt: transfer.transferredAt, accountLast5: transfer.accountLast5 }, keyFor('submit', p.orderId), p.orderId));
    keys.delete('submit:' + p.orderId);
  }
}

/** Admin: confirm (or reject) the shipping part for each grouped redemption awaiting review. Returns orders not ready. */
export async function decideMallShipping(api: PointsMallCheckoutApi, parts: MallPart[],
  decision: { confirm: true; bankReceivedAt: string; reference: string } | { confirm: false; reason: string }) {
  const notReported: string[] = [];
  for (const p of parts) {
    const o = await firstValueFrom(api.order(p.orderId, true));
    if (o.paymentState !== 'awaiting_review' || !o.paymentId) {
      if (o.paymentState === 'awaiting_payment') notReported.push(p.orderId);
      continue;
    }
    const step = decision.confirm ? 'confirm' : 'reject';
    const report = o.payments.find((x) => String(x.paymentId) === String(o.paymentId));
    const body = decision.confirm
      ? { expectedState: 'awaiting_review', paymentId: o.paymentId, amount: report?.amount ?? o.shippingFee, bankReceivedAt: decision.bankReceivedAt, reference: decision.reference }
      : { expectedState: 'awaiting_review', paymentId: o.paymentId, reason: decision.reason };
    await firstValueFrom(api.write(true, step, body, keyFor(step, p.orderId), p.orderId));
    keys.delete(step + ':' + p.orderId);
  }
  return notReported;
}
