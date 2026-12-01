// D2D_ORDER_DEMO_ONLY. Reuses the website's existing cashOrders list; memory only.
import { DemoSkuCart } from './sku-cart-demo';
import { PUBLIC_CATALOG_DEMO } from './public-catalog-fixtures';
import { PublicFamily } from '../app/catalog/catalog-api';
export function demoStockFamily(
  source: PublicFamily,
  overrides: Map<string, number>,
): PublicFamily {
  const f = structuredClone(source);
  for (const s of f.skus) {
    s.maxQuantity = overrides.get(s.skuId) ?? s.maxQuantity;
    s.availability = s.maxQuantity ? 'available' : 'sold_out';
  }
  const available = f.skus.filter((s) => s.maxQuantity > 0);
  f.availability = available.length ? 'available' : 'sold_out';
  if (!available.length) {
    f.priceSummary = {
      kind: 'unavailable',
      paired: false,
      basisSkuId: null,
      regular: null,
      member: null,
    };
    return f;
  }
  const regular = {
      min: Math.min(...available.map((s) => Number(s.regularPrice))).toFixed(2),
      max: Math.max(...available.map((s) => Number(s.regularPrice))).toFixed(2),
      from: false,
    },
    member = {
      min: Math.min(...available.map((s) => Number(s.memberPrice ?? s.regularPrice))).toFixed(2),
      max: Math.max(...available.map((s) => Number(s.memberPrice ?? s.regularPrice))).toFixed(2),
      from: false,
    };
  const basis = available.find(
      (s) => s.regularPrice === regular.min && (s.memberPrice ?? s.regularPrice) === member.min,
    ),
    different = regular.min !== regular.max || member.min !== member.max;
  if (basis && different) {
    regular.from = regular.min !== regular.max;
    member.from = member.min !== member.max;
  }
  f.priceSummary = {
    kind: !basis ? 'range' : different ? 'from' : 'single',
    paired: !!basis,
    basisSkuId: basis?.skuId ?? null,
    regular,
    member,
  };
  return f;
}
export class DemoSkuOrders {
  requests = new Map<string, { hash: string; result: any }>();
  scenario = 'normal';
  constructor(
    private cart: DemoSkuCart,
    private orders: any[],
  ) {}
  create(owner: string, b: any, key: string) {
    const scope = owner + ':' + key.toLowerCase(),
      hash = JSON.stringify(b),
      prior = this.requests.get(scope);
    if (prior) {
      if (prior.hash !== hash) throw { status: 409, message: '模擬冪等內容衝突' };
      return { ...prior.result, replayed: true };
    }
    const token = this.cart.tokens.get(b.quoteToken),
      view = this.cart.view(owner),
      canonical = (x: any[]) =>
        JSON.stringify(
          x
            .map((i) => ({ skuId: i.skuId, quantity: i.quantity }))
            .sort((a, b) => Number(a.skuId) - Number(b.skuId)),
        );
    if (
      !token ||
      token.owner !== owner ||
      token.exp <= Date.now() ||
      token.address !== JSON.stringify(b.recipient) ||
      token.revision !== view.revision ||
      canonical(b.items) !== canonical(view.items)
    )
      throw { status: 409, message: '合成購物車、報價或收件資料不同' };
    const total = view.items.reduce((n, i) => n + Number(i.subtotal), 0);
    if (this.scenario === 'stock' || view.items.some((i) => i.status !== 'available'))
      throw { status: 409, message: '合成 SKU 庫存不足，整單未建立' };
    if (this.scenario === 'price' || total !== token.total)
      throw { status: 409, message: '合成價格已變更，請重新確認報價' };
    const id = 9101 + this.orders.filter((o) => o.sku_order).length,
      items = view.items.map((i, index) => {
        const f = PUBLIC_CATALOG_DEMO.find((f) => f.familyId === i.familyId)!,
          s = f.skus.find((s) => s.skuId === i.skuId)!;
        return {
          id: id * 10 + index,
          orderItemId: String(id * 10 + index),
          product_id: Number(i.skuId),
          skuId: i.skuId,
          product_name: i.name,
          quantity: i.quantity,
          price: Number(i.unitPrice),
          unitPrice: i.unitPrice,
          subtotal: Number(i.subtotal),
          snapshot_status: 'captured',
          sku_snapshot: {
            schemaVersion: 1,
            familyId: f.familyId,
            skuId: i.skuId,
            name: i.name,
            label: i.label,
            options: s.options,
            unitPrice: i.unitPrice,
            productKind: 'fixed_physical',
            fulfillmentKind: 'shipping',
          },
        };
      });
    const order = {
      id,
      orderId: String(id),
      sku_order: true,
      user_id: Number(owner),
      user_name: '合成會員',
      receiver_name: b.recipient.name,
      receiver_phone: b.recipient.phone,
      receiver_email: b.receiverEmail,
      receiver_address:
        b.recipient.postalCode +
        ' ' +
        b.recipient.city +
        b.recipient.district +
        b.recipient.address,
      total_amount: total,
      order_status: '待付款',
      payment_status: '未付款',
      payment_method: 'bank_transfer',
      order_type: 'cash',
      created_at: new Date().toISOString(),
      items,
      payments: [],
      shipments: [],
    };
    for (const i of view.items) this.cart.stockOverrides.set(i.skuId, i.maxQuantity - i.quantity);
    this.orders.unshift(order);
    this.cart.carts.delete(owner);
    const result = {
      orderId: String(id),
      total: total.toFixed(2),
      orderStatus: '待付款',
      paymentStatus: '未付款',
      stockDeducted: true,
    };
    this.requests.set(scope, { hash, result });
    if (this.scenario === 'unknown')
      throw { status: 503, message: '合成提交結果不明，請依原請求鍵查詢', outcome: 'unknown' };
    return result;
  }
  detail(owner: string, id: string) {
    const o = this.orders.find(
      (o) => o.sku_order && String(o.id) === id && String(o.user_id) === owner,
    );
    if (!o) throw { status: 404, message: '找不到合成 SKU 訂單' };
    return {
      ...o,
      items: o.items.map((i: any) => ({
        ...i,
        snapshot: i.sku_snapshot,
        snapshotStatus: 'captured',
      })),
    };
  }
  lookup(owner: string, key: string, cancel = false) {
    const r = this.requests.get(owner + ':' + (cancel ? 'cancel:' : '') + key.toLowerCase());
    return r
      ? { status: 'committed', result: r.result, retryAllowed: false }
      : { status: 'not_found', retryAllowed: false };
  }
  cancel(owner: string, id: string, b: any, key: string) {
    const scope = owner + ':cancel:' + key.toLowerCase(),
      hash = JSON.stringify({ id, ...b }),
      prior = this.requests.get(scope);
    if (prior) {
      if (prior.hash !== hash) throw { status: 409, message: '取消鍵內容不同' };
      return prior.result;
    }
    const o = this.detail(owner, id);
    if (
      o.payment_status !== '未付款' ||
      !['待付款', '已成立', '已取消'].includes(o.order_status) ||
      !b.reason
    )
      throw { status: 409, message: '未核准此取消或退款' };
    const actual = this.orders.find((o) => String(o.id) === id)!;
    if (actual.order_status !== '已取消') {
      for (const i of o.items)
        this.cart.stockOverrides.set(
          i.skuId,
          (this.cart.stockOverrides.get(i.skuId) || 0) + i.quantity,
        );
      actual.order_status = '已取消';
    }
    const result = { orderId: id, cancelled: true, refunded: false };
    this.requests.set(scope, { hash, result });
    if (this.scenario === 'cancel_unknown')
      throw { status: 503, outcome: 'unknown', message: '合成取消結果不明' };
    return result;
  }
}
