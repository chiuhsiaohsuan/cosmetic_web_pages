// POINTS_EXECUTIVE_DEMO_ONLY. Memory only; no fetch, database or real order capability.
import { PUBLIC_CATALOG_DEMO } from './public-catalog-fixtures';
import { SkuCartDto, SkuCartLine } from '../app/catalog/sku-cart';
export class DemoSkuCart {
  stockOverrides = new Map<string, number>();
  carts = new Map<string, { id: string; skuId: string; quantity: number }[]>();
  requests = new Map<string, { body: string; result: SkuCartDto }>();
  tokens = new Map<string, any>();
  next = 8001;
  scenario = 'normal';
  revision(owner: string) {
    return (this.carts.get(owner) || [])
      .map((x) => x.id + ':' + x.skuId + ':' + x.quantity)
      .join('|')
      .split('')
      .reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 5381)
      .toString(16)
      .padStart(64, '0');
  }
  view(owner: string): SkuCartDto {
    return {
      ownerId: owner,
      revision: this.revision(owner),
      checkoutAllowed: false,
      stockReserved: false,
      items: (this.carts.get(owner) || []).map((row) => {
        const f = PUBLIC_CATALOG_DEMO.find((f) => f.skus.some((s) => s.skuId === row.skuId))!,
          s = f.skus.find((s) => s.skuId === row.skuId)!;
        const unit = (
            Number(s.memberPrice ?? s.regularPrice) + (this.scenario === 'price' ? 100 : 0)
          ).toFixed(2),
          max = this.scenario === 'stock' ? 0 : (this.stockOverrides.get(s.skuId) ?? s.maxQuantity);
        return {
          cartItemId: row.id,
          skuId: s.skuId,
          familyId: f.familyId,
          name: f.name,
          label: s.label,
          quantity: row.quantity,
          maxQuantity: max,
          regularPrice: s.regularPrice,
          memberPrice: unit,
          unitPrice: unit,
          subtotal: (Number(unit) * row.quantity).toFixed(2),
          imageUrl: s.imageUrl || f.imageUrl,
          productKind: 'fixed_physical',
          fulfillmentKind: 'shipping',
          status:
            this.scenario === 'inactive'
              ? 'unavailable'
              : row.quantity > max
                ? 'insufficient_stock'
                : 'available',
          blocker: row.quantity > max ? 'SKU_QUANTITY_UNAVAILABLE' : null,
        };
      }),
    };
  }
  mutate(owner: string, body: any, key: string) {
    const signature = JSON.stringify(body),
      scope = owner + ':' + key,
      prior = this.requests.get(scope);
    if (prior) {
      if (prior.body !== signature) throw { status: 409, message: '合成請求鍵內容不同' };
      return prior.result;
    }
    if (body.expectedRevision !== this.revision(owner))
      throw { status: 409, message: '合成購物車已變更，請重新讀取' };
    if (
      !Array.isArray(body.items) ||
      new Set(body.items.map((x: any) => x.skuId)).size !== body.items.length
    )
      throw { status: 400, message: '合成規格清單無效' };
    const rows = structuredClone(this.carts.get(owner) || []);
    for (const x of body.items) {
      const f = PUBLIC_CATALOG_DEMO.find((f) => f.skus.some((s) => s.skuId === x.skuId)),
        s = f?.skus.find((s) => s.skuId === x.skuId);
      if (
        !s ||
        !Number.isSafeInteger(x.quantity) ||
        x.quantity < 0 ||
        x.quantity > s.maxQuantity ||
        (x.quantity && (this.scenario === 'stock' || this.scenario === 'inactive'))
      )
        throw { status: 409, message: '合成規格下架或數量不足' };
      const old = rows.find((r) => r.skuId === x.skuId);
      if (old) old.quantity = x.quantity;
      else if (x.quantity)
        rows.push({ id: String(this.next++), skuId: x.skuId, quantity: x.quantity });
    }
    this.carts.set(
      owner,
      rows.filter((x) => x.quantity),
    );
    const result = this.view(owner);
    this.requests.set(scope, { body: signature, result: structuredClone(result) });
    if (this.scenario === 'unknown')
      throw { status: 503, message: '模擬提交回應不明，請重新讀取購物車', outcome: 'unknown' };
    return result;
  }
  quote(owner: string, b: any) {
    const cart = this.view(owner),
      prior = b.previousQuoteToken ? this.tokens.get(b.previousQuoteToken) : null;
    if (b.previousQuoteToken && (!prior || prior.owner !== owner || prior.exp <= Date.now()))
      throw { status: 409, message: '合成報價無效或已過期' };
    if (
      prior &&
      (prior.address !== JSON.stringify(b.recipient) || prior.revision !== cart.revision)
    )
      throw { status: 409, message: '合成收件資料或購物車已變更' };
    const subtotal = cart.items.reduce((n, x) => n + Number(x.subtotal), 0),
      blocked = cart.items.filter((x) => x.status !== 'available'),
      changed = !!prior && prior.total !== subtotal;
    const token = blocked.length ? null : 'DEMO-ONLY-QUOTE-' + crypto.randomUUID();
    if (token)
      this.tokens.set(token, {
        owner,
        address: JSON.stringify(b.recipient),
        revision: cart.revision,
        total: subtotal,
        exp: Date.now() + 120000,
      });
    return {
      status: changed ? 409 : 200,
      result: {
        lines: cart.items,
        regularSubtotal: cart.items
          .reduce((n, x) => n + Number(x.regularPrice) * x.quantity, 0)
          .toFixed(2),
        subtotal: subtotal.toFixed(2),
        shippingFee: '0.00',
        total: subtotal.toFixed(2),
        quoteToken: token,
        requiresConfirmation: !prior || changed,
        priceOrPolicyChanged: changed,
        blockers: blocked.map((x) => ({ skuId: x.skuId, code: 'SKU_NOT_AVAILABLE' })),
        checkoutAllowed: false,
        stockReserved: false,
        expiresInSeconds: 120,
        purpose: 'quote_only',
      },
    };
  }
}
