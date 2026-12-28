'use strict';
const crypto = require('node:crypto'),
  V = require('./sku-validation'),
  Cart = require('./sku-cart');
const M = require('./money');
const E = require('./promotion-engine');
const CALCULATION_VERSION = 2;
const RELEASE_CALCULATION_VERSION = 3;
const calculationVersion=p=>p?.releaseVersion===require('./commerce-policy').VERSION?RELEASE_CALCULATION_VERSION:CALCULATION_VERSION;
function codec(key, now = () => Date.now()) {
  if (!Buffer.isBuffer(key) || key.length !== 32)
    throw Error('Independent 32-byte quote key required');
  const aad = Buffer.from('sku-physical-quote:v1:not-an-order');
  return {
    issue(value, ttl) {
      const iv = crypto.randomBytes(12),
        cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const body = Buffer.concat([
        cipher.update(
          JSON.stringify({
            ...value,
            purpose: 'sku-physical-quote',
            v: 1,
            iat: now(),
            exp: now() + ttl * 1000,
          }),
        ),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
    },
    read(token) {
      try {
        if (
          typeof token !== 'string' ||
          token.length < 60 ||
          token.length > 60000 ||
          !/^[\w-]+$/.test(token)
        )
          throw Error();
        const b = Buffer.from(token, 'base64url');
        if (b.toString('base64url') !== token) throw Error();
        const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        d.setAAD(aad);
        d.setAuthTag(b.subarray(12, 28));
        const value = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]));
        if (
          value.purpose !== 'sku-physical-quote' ||
          value.v !== 1 ||
          !Number.isSafeInteger(value.exp) ||
          !Number.isSafeInteger(value.iat) ||
          value.iat > now() ||
          value.exp <= now()
        )
          throw Error();
        return value;
      } catch {
        V.fail('SKU_QUOTE_INVALID', '報價無效或已過期，請重新報價', 409);
      }
    },
  };
}
function policy(p) {
  if (
    !p ||
    typeof p.version !== 'string' ||
    !p.version ||
    !Number.isInteger(p.ttlSeconds) ||
    p.ttlSeconds < 1 ||
    p.ttlSeconds > 3600 ||
    !Number.isInteger(p.maxQuantity) ||
    p.maxQuantity < 1 ||
    p.maxQuantity > 100 ||
    !Array.isArray(p.shippingRegions) ||
    !p.shippingRegions.length ||
    p.shippingRegions.some((x) => typeof x !== 'string' || !x) ||
    // 'fixed': one approved fee. 'methods': fees come from admin-managed shipping_methods (schema 050).
    !(
      (p.shippingMode === 'fixed' && /^\d+\.00$/.test(p.shippingFee || '')) ||
      (p.shippingMode === 'methods' && p.shippingFee === undefined)
    )
  )
    V.fail('SKU_QUOTE_POLICY_NOT_READY', '報價及配送政策尚未核准', 503);
  if (p.shippingMode === 'fixed') Cart.money(p.shippingFee);
  if(p.releaseVersion!==undefined){const release=require('./commerce-policy');if(p.releaseVersion!==release.VERSION||!release.enabled()||p.moneyMode!==release.MONEY_MODE||!Array.isArray(p.paymentMethods)||p.paymentMethods.length!==1||p.paymentMethods[0]!=='bank_transfer')V.fail('COMMERCE_POLICY_INVALID','新版政策尚未核准',503);release.pricing([],p.shippingFee??'0.00',p.discountBps||0);}
  return p;
}
const methodsMode = (p) => p?.shippingMode === 'methods';
// Store pickup recipient: who collects the parcel and which convenience store (entered by the member).
function storeRecipient(b) {
  V.fields(b, ['name', 'phone', 'storeId', 'storeName', 'storeAddress']);
  const MV = require('./member-validation');
  return {
    name: MV.text(b.name, 1, 50, '姓名'),
    phone: MV.phone(b.phone),
    storeId: MV.text(b.storeId, 1, 32, '門市代碼'),
    storeName: MV.text(b.storeName, 1, 100, '門市名稱'),
    storeAddress: MV.text(b.storeAddress, 3, 200, '門市地址'),
  };
}
// Recipient shape follows the method: home/post delivery needs an address, store pickup needs a store.
// A method linked to 綠界物流 (while it is switched on) also needs ECPay's name / mobile / store-or-address rules.
function destination(method, b) {
  const r = method.destination === 'store' ? storeRecipient(b) : recipient(b);
  const subtype = ecpaySubtype(method);
  if (subtype) require('./ecpay-logistics').checkRecipient(subtype, r);
  return r;
}
const ecpaySubtype = (m) => (m.ecpaySubtype && require('./ecpay-logistics').config().enabled ? m.ecpaySubtype : null);
// Resolve the member's chosen method; only active methods enabled for general products are accepted.
async function deliveryMethod(c, code) {
  const m = await require('./shipping-methods').find(c, code, 'general', { lock: true });
  if (!m) V.fail('SKU_DELIVERY_METHOD_UNAVAILABLE', '此配送方式目前無法使用，請重新選擇', 409);
  return m;
}
const deliverySnapshot = (m) => ({ code: m.code, label: m.label, destination: m.destination, ...(ecpaySubtype(m) ? { ecpay: ecpaySubtype(m) } : {}) });
function recipient(b) {
  V.fields(b, ['name', 'phone', 'city', 'district', 'postalCode', 'address']);
  const a = require('./member-validation').address({
    recipientName: b.name,
    phone: b.phone,
    county: b.city,
    district: b.district,
    postalCode: b.postalCode,
    detail: b.address,
    dataVersion: require('./data/taiwan-postal-areas.json').version,
  });
  return {
    name: a.recipientName,
    phone: a.phone,
    city: a.county,
    district: a.district,
    postalCode: a.postalCode,
    address: a.detail,
  };
}
const comparison = (lines) =>
  lines.map((x) => ({
    skuId: x.skuId,
    quantity: x.quantity,
    familyId: x.familyId,
    familyVersion: x.familyVersion,
    skuVersion: x.skuVersion,
    specDigest: x.specDigest,
    unitPrice: x.unitPrice,
    productKind: x.productKind,
    fulfillmentKind: x.fulfillmentKind,
  }));
/**
 * The money part of a quote: 優惠組合 / 加價購, 滿額優惠 / 滿額贈, the release pricing and the coupon, on the cart's
 * lines with the listed shipping fee. Shared by quote (with the recipient) and preview (the cart page, no recipient yet).
 */
async function priceCart(c, cart, p, { listedShippingFee, couponRequest, actor, phone, couponLock = false, withOptions = false }) {
  const total = cart.items.reduce(
      (n, x) => n + (x.subtotal ? M.parseMoneyToCents(x.subtotal) : 0n),
      0n,
    ),
    shipping = M.parseMoneyToCents(listedShippingFee);
  if (total + shipping > M.MAX_CENTS) V.fail('SKU_CART_TOTAL_OVERFLOW', '報價金額超出範圍', 409);
  const release = calculationVersion(p) === RELEASE_CALCULATION_VERSION;
  // 會員等級 (084): the buyer's tier picks the tier-only 滿額優惠 / 滿額贈 / 加價購 and the tier's free shipping.
  const Tiers = require('./member-tiers');
  const viewer = cart.member === false ? false : await Tiers.viewerTier(c, actor);
  // 優惠組合 (phase 5, release pricing only): 組合價 / 搭配優惠 come off the lines they use, before 滿額.
  let combo = release ? await E.combosFor(c, cart.items, { isMember: cart.member !== false }) : null;
  // 加價購 (075): a line discount like 優惠組合, decided on the goods after 優惠組合 (the add-on line itself not counted).
  if (combo) {
    const afterCombo = total - combo.lineCents.reduce((n, x) => n + x, 0n);
    const addon = E.addonsFor(await E.activeAddons(c, viewer), cart.items, afterCombo, combo.lineCents);
    if (addon.applied.length) combo = { applied: [...combo.applied, ...addon.applied], lineCents: combo.lineCents.map((x, i) => x + addon.lineCents[i]) };
  }
  const priced = cart.items.map((x, i) => [x, i]).filter(([x]) => x.subtotal);
  const comboCents = combo ? combo.lineCents.reduce((n, x) => n + x, 0n) : 0n;
  const comboLines = comboCents ? priced.map(([, i]) => combo.lineCents[i]) : null;
  // 滿額優惠 (行銷活動 phase 3, release pricing only): goods at their (promotion) prices after 優惠組合, before shipping, decide it.
  const deal = release ? E.bestThreshold(await E.activeThresholds(c, viewer), total - comboCents, shipping) : null;
  let shippingFee = deal?.freeShipping ? '0.00' : listedShippingFee;
  // 等級免運 (084): 藍鑽 / 紅鑽 goods (after 行銷活動, before the coupon) reaching the tier's free-shipping amount ship free.
  let tierShipping = null;
  if (release && viewer && viewer !== 'white' && shippingFee !== '0.00' && shipping > 0n) {
    const tiers = await Tiers.settings(c), min = tiers?.[viewer]?.freeShippingMin;
    if (min != null && total - comboCents - (deal ? deal.discountCents : 0n) >= BigInt(min) * 100n) {
      tierShipping = { tier: viewer, name: Tiers.NAMES[viewer], minAmount: M.formatCents(BigInt(min) * 100n), waivedShippingFee: listedShippingFee };
      shippingFee = '0.00';
    }
  }
  // 滿額贈 (075): decided on the same goods as 滿額優惠; the order takes it from the gift's stock.
  const gift = release ? E.bestGift(await E.activeGifts(c, viewer), total - comboCents) : null;
  const threshold = deal ? { promotionId: deal.id, name: deal.name, membersOnly: deal.membersOnly, tier: deal.tier ?? null, minAmount: M.formatCents(deal.minCents),
    discount: M.formatCents(deal.discountCents), freeShipping: deal.freeShipping, waivedShippingFee: deal.freeShipping ? listedShippingFee : '0.00' } : null;
  let pricing=release?require('./commerce-policy').pricing(priced.map(([x])=>x.subtotal),shippingFee,p.discountBps||0,deal?deal.discountCents:0n,comboLines):null;
  // 優惠券 (063, release pricing only): one per order, on the goods left after 行銷活動; a coupon that cannot be used
  // leaves the quote as it was and says why (couponRejected).
  let coupon = null, couponApplied = null, couponRejected = null, couponOptions = null;
  // 可使用的優惠券: the member's coupons checked against the goods before any coupon (one coupon per order).
  if (withOptions && pricing && cart.member !== false)
    couponOptions = await require('./coupons').options(c, { owner: actor, phone, goodsCents: M.parseMoneyToCents(pricing.subtotal), shippingCents: M.parseMoneyToCents(shippingFee) });
  if (couponRequest) {
    const Coupons = require('./coupons');
    const checked = !pricing ? { ok: false, message: '目前無法使用優惠券' } : await Coupons.evaluate(c, { owner: actor, member: cart.member !== false,
      phone, req: couponRequest, goodsCents: M.parseMoneyToCents(pricing.subtotal), shippingCents: M.parseMoneyToCents(shippingFee), lock: couponLock });
    if (!checked.ok) couponRejected = { message: checked.message };
    else {
      couponApplied = checked.applied;
      if (couponApplied.shippingWaivedCents > 0n) shippingFee = '0.00';
      pricing=require('./commerce-policy').pricing(priced.map(([x])=>x.subtotal),shippingFee,p.discountBps||0,deal?deal.discountCents:0n,comboLines,couponApplied.discountCents);
      coupon = Coupons.publicApplied(couponApplied, pricing.couponDiscount ? M.parseMoneyToCents(pricing.couponDiscount) : 0n);
    }
  }
  return { total, release, combo, comboLines, deal, gift, threshold, tierShipping, pricing, shippingFee, coupon, couponApplied, couponRejected, couponOptions };
}
async function quote(c, owner, body, { codec: tokens, policy: configured, authVersion = 0, couponLock = false, withOptions = false }) {
  const p = policy(configured);
  V.fields(body, methodsMode(p) ? ['recipient', 'previousQuoteToken', 'deliveryCode', 'coupon'] : ['recipient', 'previousQuoteToken', 'coupon']);
  // 優惠券 (063): { code } or { memberCouponId }; checked below, after 行銷活動.
  const couponRequest = require('./coupons').request(body.coupon);
  const delivery = methodsMode(p) ? await deliveryMethod(c, body.deliveryCode) : null;
  const address = delivery ? destination(delivery, body.recipient) : recipient(body.recipient);
  const cart = await Cart.get(c, owner, p);
  if (!cart.items.length) V.fail('SKU_CART_EMPTY', '購物車尚無商品', 409);
  // The digest binds the destination and (in methods mode) the chosen method, so switching method re-quotes.
  const addressDigest = V.digest(delivery ? { delivery: deliverySnapshot(delivery), address } : address),
    actor = cart.ownerId;
  let previous;
  if (body.previousQuoteToken) {
    previous = tokens.read(body.previousQuoteToken);
    assertCalculationVersion(previous,p);
    if (
      previous.ownerId !== actor ||
      previous.actorId !== actor ||
      previous.authVersion !== authVersion
    )
      V.fail('SKU_QUOTE_OWNER_MISMATCH', '報價不屬於目前會員或登入已變更', 403);
    if (previous.addressDigest !== addressDigest || previous.cartRevision !== cart.revision)
      V.fail('SKU_CART_OR_ADDRESS_CHANGED', '商品或收件資料已變更，請重新報價', 409);
  }
  const blockers = cart.items
    .filter((x) => x.status !== 'available')
    .map((x) => ({ skuId: x.skuId, code: x.blocker }));
  // No implicit shipping fallback; profile and approved region must match exactly.
  for (const l of cart.items) {
    if (l.status !== 'available') continue;
    const [[f]] = await c.query(
      'SELECT fulfillment_profile FROM product_families WHERE id=CAST(? AS UNSIGNED)',
      [l.familyId],
    );
    let profile;
    try {
      profile =
        typeof f?.fulfillment_profile === 'string'
          ? JSON.parse(f.fulfillment_profile)
          : f?.fulfillment_profile;
    } catch {}
    if (
      !profile ||
      profile.kind !== 'shipping' ||
      profile.temperature !== 'ambient' ||
      profile.policyVersion !== p.version ||
      // Approved regions apply to address delivery; store pickup has no county/district.
      (!(delivery && delivery.destination === 'store') && !p.shippingRegions.includes(address.city + '|' + address.district))
    )
      blockers.push({ skuId: l.skuId, code: 'SKU_DELIVERY_NOT_APPROVED' });
  }
  const listedShippingFee = delivery ? delivery.fee : p.shippingFee;
  const { total, combo, comboLines, threshold, tierShipping, gift, pricing, shippingFee, coupon, couponApplied, couponRejected, couponOptions } =
    await priceCart(c, cart, p, { listedShippingFee, couponRequest, actor, phone: address.phone, couponLock, withOptions });
  // What each combo took off, and each priced line's share (the order snapshots both; refunds read the paid amounts).
  const combos = comboLines ? { combos: combo.applied, comboLines: comboLines.map((x) => M.formatCents(x)) } : {};
  if(pricing)for(const item of cart.items){if(item.regularPrice)require('./commerce-policy').integerMoney(item.regularPrice);if(item.memberPrice)require('./commerce-policy').integerMoney(item.memberPrice);}
  const quotedTotal=pricing?pricing.total:M.formatCents(total+M.parseMoneyToCents(listedShippingFee));
  // 點數贈點 preview for members (display only: the order pins the promotion running when it is placed).
  // Members also see the points the whole order would earn: NT$1 of goods paid (after discounts, without shipping) = 1 point.
  let bonus=null,points=null;
  if(pricing&&cart.member!==false){const goods=M.parseMoneyToCents(pricing.subtotal),base=Number(goods/100n),b=E.bestBonus(await E.activeBonuses(c),goods);if(b)bonus={promotionId:b.promotionId,name:b.name,estimatedPoints:E.pointsWithBonus(base,goods,b)};points={estimated:b?bonus.estimatedPoints:base};}
  const envelope = {
    calculationVersion: calculationVersion(p),
    ownerId: actor,
    actorId: actor,
    buyerId: actor,
    authVersion,
    member: cart.member !== false,
    cartRevision: cart.revision,
    addressDigest,
    policyDigest: V.digest(p),
    policyVersion: p.version,
    lines: comparison(cart.items),
    observedStockVersions: cart.items.map((x) => [x.skuId, x.stockVersion]),
    shippingFee,
    ...(delivery ? { delivery: deliverySnapshot(delivery) } : {}),
    total: quotedTotal,
    ...(pricing?{pricing}:{}),
    ...combos,
    ...(threshold ? { threshold } : {}),
    ...(tierShipping ? { tierShipping } : {}),
    ...(gift ? { gift } : {}),
    ...(coupon ? { coupon, couponRequest } : {}),
  };
  const changed =
    !!previous &&
    (previous.policyDigest !== envelope.policyDigest ||
      V.digest(previous.lines) !== V.digest(envelope.lines) ||
      previous.total !== envelope.total);
  const result = {
    lines: cart.items,
    regularSubtotal: M.formatCents(
      cart.items.reduce(
        (n, x) =>
          n + (x.regularPrice ? M.parseMoneyToCents(x.regularPrice) * BigInt(x.quantity) : 0n),
        0n,
      )),
    subtotal: pricing?pricing.subtotal:M.formatCents(total),
    shippingFee,
    ...(delivery ? { delivery: deliverySnapshot(delivery) } : {}),
    total: quotedTotal,
    ...(pricing?{pricing}:{}),
    ...combos,
    ...(threshold ? { threshold } : {}),
    ...(tierShipping ? { tierShipping } : {}),
    ...(gift ? { gift } : {}),
    ...(bonus ? { bonus } : {}),
    ...(points ? { points } : {}),
    ...(coupon ? { coupon } : {}),
    ...(couponRejected ? { couponRejected } : {}),
    ...(couponOptions ? { couponOptions } : {}),
    policyVersion: p.version,
    quoteToken: blockers.length ? null : tokens.issue(envelope, p.ttlSeconds),
    expiresInSeconds: p.ttlSeconds,
    blockers,
    requiresConfirmation: !previous || changed,
    priceOrPolicyChanged: changed,
    checkoutAllowed: false,
    stockReserved: false,
    purpose: 'quote_only',
  };
  // couponApplied stays on the server (the order records it; it holds the buyer key).
  return { status: changed ? 409 : 200, result, ...(couponApplied ? { couponApplied } : {}) };
}
/**
 * 購物車頁的金額預覽: the goods after 會員價 / 行銷活動 and the chosen coupon, before a recipient or delivery method is
 * known. Shipping is not shown: it is priced with the cheapest active method (or the fixed fee) only so 滿額免運 and a
 * free-shipping coupon can be judged; the checkout quote decides the real amounts. Nothing is reserved or recorded.
 */
async function preview(c, owner, body, { policy: configured }) {
  const p = policy(configured);
  V.fields(body, ['coupon']);
  const couponRequest = require('./coupons').request(body.coupon);
  const cart = await Cart.get(c, owner, p);
  if (!cart.items.length) V.fail('SKU_CART_EMPTY', '購物車尚無商品', 409);
  let listedShippingFee = p.shippingFee;
  if (methodsMode(p)) {
    const fees = (await require('./shipping-methods').list(c, { channel: 'general' })).map((m) => M.parseMoneyToCents(m.fee));
    listedShippingFee = M.formatCents(fees.length ? fees.reduce((a, b) => (b < a ? b : a)) : 0n);
  }
  const r = await priceCart(c, cart, p, { listedShippingFee, couponRequest, actor: cart.ownerId, phone: null, withOptions: true });
  const regular = cart.items.reduce((n, x) => n + (x.regularPrice ? M.parseMoneyToCents(x.regularPrice) * BigInt(x.quantity) : 0n), 0n);
  const goods = r.pricing ? M.parseMoneyToCents(r.pricing.subtotal) : r.total;
  return {
    member: cart.member !== false,
    regularSubtotal: M.formatCents(regular),
    // 會員價與行銷活動 (line prices, 優惠組合 / 加價購, 滿額折扣); the coupon is listed on its own.
    promotionDiscount: M.formatCents(regular - goods - (r.pricing?.couponDiscount ? M.parseMoneyToCents(r.pricing.couponDiscount) : 0n)),
    ...(r.threshold ? { threshold: { name: r.threshold.name, discount: r.threshold.discount, freeShipping: r.threshold.freeShipping } } : {}),
    ...(r.gift ? { gift: r.gift } : {}),
    ...(r.tierShipping ? { tierShipping: { name: r.tierShipping.name, minAmount: r.tierShipping.minAmount } } : {}),
    ...(r.coupon ? { coupon: { name: r.coupon.name, code: r.coupon.code, discountType: r.coupon.discountType, discount: r.coupon.discount, freeShipping: r.coupon.shippingWaived !== '0.00' } } : {}),
    ...(r.couponRejected ? { couponRejected: r.couponRejected } : {}),
    ...(r.couponOptions ? { couponOptions: r.couponOptions } : {}),
    subtotal: M.formatCents(goods),
    blocked: cart.items.some((x) => x.status !== 'available'),
  };
}
function assertCalculationVersion(value,p) {
  if (value?.calculationVersion !== calculationVersion(p)) V.fail('SKU_QUOTE_RECALCULATION_REQUIRED', 'Quote calculation version changed; request a new quote', 409);
}
module.exports = { CALCULATION_VERSION, RELEASE_CALCULATION_VERSION,calculationVersion,assertCalculationVersion, codec, policy, recipient, storeRecipient, destination, deliveryMethod, ecpaySubtype, methodsMode, comparison, quote, preview, priceCart };
