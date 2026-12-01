/** Describe the recorded shipping fee without implying that reserved points were spent. */
export function pointsOrderLabel(order: { redemption?: { shipping_fee: number | string | null } | null } | null): string {
  const value = order?.redemption?.shipping_fee;
  if (value === null || value === undefined || value === '') return '點數兌換（運費請見明細）';
  const fee = Number(value);
  if (!Number.isFinite(fee) || fee < 0) return '點數兌換（運費請見明細）';
  return fee === 0 ? '點數兌換・免運' : `點數兌換・運費 NT$ ${fee.toLocaleString('zh-TW')}`;
}
