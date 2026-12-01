// POINTS_EXECUTIVE_DEMO_ONLY. No database, fetch, persistence or formal execution adapter.
import { SkuOffer, PointsConfirmation } from '../app/catalog/sku-points-api';
export class DemoSkuPoints {
  pending = new Map<string, { key: string; body: PointsConfirmation }>();
  scenario = 'normal';
  offers: SkuOffer[] = [30, 200].map((ml, i) => ({
    offerId: String(1901 + i),
    skuId: String(1901 + i),
    familyId: '9007199254745001',
    name: '柔潤精華（合成兌換品）',
    label: ml + 'ml',
    code: 'DEMO-POINTS-' + ml,
    offerVersion: '1',
    pointsEach: i ? 80 : 40,
    perOrderLimit: 2,
    status: 'active',
    inStock: true,
    catalogVisibility: 'points_only',
    productKind: 'fixed_physical',
    imageUrl: '/uploads/demo-serum-' + ml + '.svg',
    memberLimitUnit: 'unlimited',
    perMemberLimit: null,
    memberLimitScope: 'sku_lifetime',
    startsAt: null,
    endsAt: null,
    shippingMode: 'free',
  }));
  stock = new Map([
    ['1901', 8],
    ['1902', 3],
  ]);
  balances = new Map<string, number>();
  requests = new Map<string, { body: string; result: any }>();
  quotes = new Map<
    string,
    { owner: string; body: PointsConfirmation; version: string; cost: number }
  >();
  orders: any[] = [];
  available(owner: string) {
    return this.balances.get(owner) ?? (this.scenario === 'poor' ? 20 : 120);
  }
  list() {
    return {
      items: [
        {
          familyId: this.offers[0].familyId,
          name: this.offers[0].name,
          skus: this.offers.map((o) => ({
            ...o,
            inStock: this.scenario !== 'stock' && (this.stock.get(o.skuId) || 0) > 0,
            status: this.scenario === 'paused' ? 'paused' : o.status,
          })),
        },
      ],
      nextCursor: null,
      submissionEnabled: false,
    };
  }
  preview(owner: string, b: PointsConfirmation, addresses: any[]) {
    const o = this.offers.find((o) => o.skuId === b.skuId);
    if (!o) throw Error('找不到 SKU');
    if (b.expectedOfferVersion !== o.offerVersion) throw Error('Offer 已更新，請重新確認');
    if (!Number.isInteger(b.quantity) || b.quantity < 1) throw Error('數量錯誤');
    const a = addresses.find(
      (a) => String(a.id) === b.addressId && String(a.version) === b.addressVersion,
    );
    if (!a) throw Error('地址版本衝突');
    const blocks: string[] = [];
    if (this.scenario === 'stock' || (this.stock.get(o.skuId) || 0) < b.quantity)
      blocks.push('庫存不足');
    if (this.scenario === 'paused' || o.status !== 'active') blocks.push('規格已停用');
    if (this.scenario === 'expired') blocks.push('兌換期間已結束');
    const now = Date.parse('2026-10-29T00:00:00Z');
    if ((o.startsAt && Date.parse(o.startsAt) > now) || (o.endsAt && Date.parse(o.endsAt) <= now))
      blocks.push('兌換期間已結束');
    const prior = this.orders.filter((x) => x.owner === owner && x.skuId === o.skuId);
    if (
      o.memberLimitUnit !== 'unlimited' &&
      (o.memberLimitScope !== 'sku_lifetime' || !o.perMemberLimit)
    )
      blocks.push('每人限制待確認');
    if (o.memberLimitUnit === 'requests' && prior.length + 1 > o.perMemberLimit!)
      blocks.push('超過每人兌換次數');
    if (
      o.memberLimitUnit === 'units' &&
      prior.reduce((n, x) => n + x.snapshot.quantity, 0) + b.quantity > o.perMemberLimit!
    )
      blocks.push('超過每人件數限制');
    if (b.quantity > o.perOrderLimit!) blocks.push('超過每單上限');
    const points = o.pointsEach! * b.quantity;
    if (this.available(owner) < points) blocks.push('點數不足');
    const token = blocks.length ? null : crypto.randomUUID();
    if (token)
      this.quotes.set(token, {
        owner,
        body: structuredClone(b),
        version: o.offerVersion!,
        cost: points,
      });
    return {
      item: o,
      quantity: b.quantity,
      pointsRequired: points,
      available: this.available(owner),
      estimatedRemaining: Math.max(0, this.available(owner) - points),
      blockers: blocks,
      confirmationToken: token,
      submissionEnabled: false,
    };
  }
  redeem(owner: string, b: PointsConfirmation, key: string, addresses: any[]) {
    const scoped = owner + ':' + key.toLowerCase(),
      prior = this.requests.get(scoped),
      digest = JSON.stringify(b);
    if (prior) {
      if (prior.body !== digest) throw Error('相同鍵不能用於不同內容');
      return { unknown: false, result: prior.result, replayed: true };
    }
    const q = this.quotes.get(b.confirmationToken || ''),
      o = this.offers.find((o) => o.skuId === b.skuId);
    if (!q || q.owner !== owner || !o) throw Error('確認資料無效');
    if (this.scenario === 'changed') {
      o.offerVersion = String(BigInt(o.offerVersion!) + 1n);
      throw Error('Offer 已變更，請重新確認');
    }
    if (
      q.version !== o.offerVersion ||
      q.cost !== o.pointsEach! * b.quantity ||
      JSON.stringify({ ...b, confirmationToken: undefined }) !== JSON.stringify(q.body)
    )
      throw Error('Offer 或確認內容已變更');
    const p = this.preview(owner, { ...b, confirmationToken: undefined }, addresses);
    if (p.blockers.length) throw Error(p.blockers.join('、'));
    const result = {
      orderId: String(29001 + this.orders.length),
      skuId: b.skuId,
      familyId: o.familyId,
      offerVersion: o.offerVersion,
      pointsSpent: q.cost,
      paymentStatus: '未付款',
      shippingPaymentStatus: 'not_required',
      snapshot: {
        ...structuredClone(o),
        quantity: b.quantity,
        pointsSpent: q.cost,
        address: structuredClone(addresses.find((a) => String(a.id) === b.addressId)),
        shipping: { mode: 'free', fee: 0 },
      },
    };
    this.stock.set(b.skuId, this.stock.get(b.skuId)! - b.quantity);
    this.balances.set(owner, this.available(owner) - q.cost);
    this.orders.push({ owner, ...result });
    this.requests.set(scoped, { body: digest, result });
    if (this.scenario === 'unknown') this.pending.set(owner, { key, body: structuredClone(b) });
    return {
      unknown: this.scenario === 'unknown',
      result: this.scenario === 'unknown' ? null : result,
      replayed: false,
    };
  }
  lookup(owner: string, key: string) {
    const row = this.requests.get(owner + ':' + key.toLowerCase());
    if (row && this.pending.get(owner)?.key.toLowerCase() === key.toLowerCase())
      this.pending.delete(owner);
    return row
      ? { status: 'committed', result: row.result, retryAllowed: false }
      : { status: 'not_found', retryAllowed: false };
  }
  save(id: string, b: any, role: string, key: string) {
    if (role !== 'admin') throw Error('僅管理員可編輯');
    const scope = 'admin:' + key.toLowerCase(),
      prior = this.requests.get(scope),
      digest = JSON.stringify({ id, b });
    if (prior) {
      if (prior.body !== digest) throw Error('請求鍵衝突');
      return prior.result;
    }
    const o = this.offers.find((o) => o.skuId === id);
    if (!o || o.offerVersion !== b.expectedOfferVersion) throw Error('Offer 版本衝突');
    if (
      !Number.isInteger(b.pointsCost) ||
      b.pointsCost < 1 ||
      !Number.isInteger(b.perOrderLimit) ||
      b.perOrderLimit < 1 ||
      b.perOrderLimit > 99 ||
      !['active', 'paused', 'draft'].includes(b.status) ||
      b.shippingMode !== 'free' ||
      b.memberLimitScope !== 'sku_lifetime' ||
      !['unlimited', 'requests', 'units'].includes(b.memberLimitUnit) ||
      (b.memberLimitUnit === 'unlimited'
        ? b.perMemberLimit !== null
        : !Number.isInteger(b.perMemberLimit) || b.perMemberLimit < 1)
    )
      throw Error('Offer 設定錯誤');
    Object.assign(o, {
      pointsEach: b.pointsCost,
      perOrderLimit: b.perOrderLimit,
      status: b.status,
      memberLimitUnit: b.memberLimitUnit,
      perMemberLimit: b.perMemberLimit,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      offerVersion: String(BigInt(o.offerVersion!) + 1n),
    });
    const result = { skuId: id, offerVersion: o.offerVersion };
    this.requests.set(scope, { body: digest, result });
    return result;
  }
}
