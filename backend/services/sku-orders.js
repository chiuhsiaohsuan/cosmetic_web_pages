'use strict';
// Original orders/items/cart/stock; caller owns transaction. No sender/pool/retry.
const V = require('./sku-validation'),
  Cart = require('./sku-cart'),
  Q = require('./sku-quote'),
  C = require('./sku-public-catalog');
const json = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
const sorted = (values) =>
  [...new Set(values)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
async function request(c, owner, key, input, kind = 'create') {
  const scope = (kind === 'create' ? 'cash-sku-v2:member:' : 'cash-sku-v2:cancel:') + owner;
  key = V.requestKey(key);
  const hash = V.digest({ canonicalVersion: 1, actor: owner, buyer: owner, kind, input });
  let inserted = true;
  try {
    await c.query('INSERT INTO order_requests(scope,request_key,payload_hash) VALUES(?,?,?)', [
      scope,
      key,
      hash,
    ]);
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    inserted = false;
  }
  const [[r]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',
    [scope, key],
  );
  if (!r || r.payload_hash !== hash)
    V.fail('SKU_IDEMPOTENCY_CONFLICT', '相同請求鍵不可用於不同訂單內容', 409);
  if (!inserted && !r.result_json)
    V.fail('SKU_REQUEST_UNRESOLVED', '原請求尚無可確認結果，請查詢原請求鍵', 503);
  return { scope, key, hash, result: r.result_json ? json(r.result_json) : null };
}
async function finish(c, r, result) {
  const [saved] = await c.query(
    'UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?',
    [JSON.stringify(result), r.scope, r.key],
  );
  if (saved.affectedRows !== 1) V.fail('SKU_ORDER_RESULT_UNSAVED', '訂單結果未能保存', 503);
  return { ...result, replayed: false };
}
async function lookup(c, owner, key, kind = 'create') {
  await Cart.actor(c, owner);
  const [[r]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=?',
    [
      (kind === 'create' ? 'cash-sku-v2:member:' : 'cash-sku-v2:cancel:') + owner,
      V.requestKey(key),
    ],
  );
  return r?.result_json
    ? { status: 'committed', result: json(r.result_json), retryAllowed: false }
    : { status: r ? 'unresolved' : 'not_found', retryAllowed: false };
}
const hintSql = `SELECT p.id AS sku_id,CAST(p.family_id AS CHAR) AS family_id,CAST(f.division_id AS CHAR) AS division_id,CAST(f.category_id AS CHAR) AS category_id,CAST(c.group_id AS CHAR) AS group_id FROM products p JOIN product_families f ON f.id=p.family_id JOIN product_categories c ON c.id=f.category_id WHERE p.id=?`;
async function lockCatalog(c, ids) {
  const hints = [];
  for (const id of sorted(ids)) {
    const [[h]] = await c.query(hintSql, [id]);
    if (!h) V.fail('SKU_NOT_MAPPED', '商品尚未具備已核對的 SKU 主檔', 409);
    hints.push(h);
  }
  for (const [table, column] of [
    ['business_divisions', 'division_id'],
    ['product_category_groups', 'group_id'],
    ['product_categories', 'category_id'],
    ['product_families', 'family_id'],
  ])
    for (const id of sorted(hints.map((h) => V.id(h[column])))) {
      const [[r]] = await c.query(
        `SELECT CAST(id AS CHAR) AS lock_id FROM ${table} WHERE id=CAST(? AS UNSIGNED) FOR SHARE`,
        [id],
      );
      if (!r) V.fail('SKU_CATALOG_CHANGED', '商品分類或主檔已變更', 409);
    }
  const products = new Map();
  for (const id of sorted(ids)) {
    const [[p]] = await c.query(
      'SELECT p.*,CAST(p.family_id AS CHAR) AS family_id,CAST(p.sku_version AS CHAR) AS sku_version,CAST(p.stock_version AS CHAR) AS stock_version FROM products p WHERE p.id=? FOR UPDATE',
      [id],
    );
    if (!p) V.fail('SKU_NOT_AVAILABLE', '找不到規格', 409);
    products.set(id, p);
  }
  for (const hint of hints) {
    const [[current]] = await c.query(hintSql, [String(hint.sku_id)]);
    if (
      V.digest(hint) !== V.digest(current) ||
      String(products.get(String(hint.sku_id)).family_id) !== hint.family_id
    )
      V.fail('SKU_CATALOG_CHANGED', '等待鎖定時商品歸屬已變更，請重新確認', 409);
  }
  return products;
}
async function create(
  c,
  owner,
  body,
  { key, codec, policy, authVersion = 0, notificationEnv = {}, isolationLevel },
) {
  if (isolationLevel !== 'READ COMMITTED')
    V.fail('SKU_ORDER_ISOLATION_REQUIRED', 'Caller 必須提供 READ COMMITTED 短交易', 503);
  owner = V.id(String(owner), 'actor');
  const methods = Q.methodsMode(policy);
  V.fields(body, methods
    ? ['items', 'quoteToken', 'recipient', 'paymentMethod', 'receiverEmail', 'deliveryCode']
    : ['items', 'quoteToken', 'recipient', 'paymentMethod', 'receiverEmail']);
  const input = {
    items: Cart.items(body.items),
    quoteToken: V.text(body.quoteToken, 60000),
    // Methods mode: a store recipient carries storeId; otherwise it is an address recipient.
    recipient: methods && body.recipient && typeof body.recipient === 'object' && 'storeId' in body.recipient
      ? Q.storeRecipient(body.recipient) : Q.recipient(body.recipient),
    ...(methods ? { deliveryCode: V.text(body.deliveryCode, 32) } : {}),
    paymentMethod: body.paymentMethod,
    receiverEmail: require('./email-policy').normalizeEmail(body.receiverEmail),
  };
  if (
    !input.items.length ||
    !input.receiverEmail ||
    !['bank_transfer', 'cash_on_delivery'].includes(input.paymentMethod)
  )
    V.fail('SKU_ORDER_INPUT_INVALID', '付款、商品或聯絡資料不完整');
  const r = await request(c, owner, key, input);
  const buyer = await Cart.actor(c, owner, 'share');
  if (r.result) return { ...r.result, replayed: true };
  Q.policy(policy);
  if (!codec) V.fail('SKU_ORDER_POLICY_NOT_READY', '報價驗證金鑰尚未核准', 503);
  // 超商取貨付款 (cash on delivery) is switched on in 後台 › 付款方式 (068); bank transfer by the checkout approval.
  const cod = input.paymentMethod === 'cash_on_delivery';
  if (cod ? !(await require('./payment-settings').effective(c)).cashOnDelivery
    : !Array.isArray(policy?.paymentMethods) || !policy.paymentMethods.includes(input.paymentMethod))
    V.fail('SKU_PAYMENT_NOT_APPROVED', cod ? '超商取貨付款目前未開放，請選擇其他付款方式' : '此付款方式尚未核准', 409);
  // Freeze the complete current cart under the same user lock as both cart writers.
  await c.query('SELECT id FROM cart_item WHERE user_id=? ORDER BY product_id,id FOR UPDATE', [
    owner,
  ]);
  const rows = await Cart.rows(c, owner);
  if (
    V.digest(rows.map((x) => ({ skuId: String(x.product_id), quantity: x.quantity }))) !==
    V.digest(input.items)
  )
    V.fail('SKU_CART_OR_ADDRESS_CHANGED', '購物車與確認明細不同', 409);
  const products = await lockCatalog(
    c,
    input.items.map((x) => x.skuId),
  );
  // The chosen method must still be active for general products and match the recipient type.
  const delivery = methods ? await Q.deliveryMethod(c, input.deliveryCode) : null;
  if (delivery && (delivery.destination === 'store') !== ('storeId' in input.recipient))
    V.fail('SKU_DELIVERY_RECIPIENT_MISMATCH', '收件資料與配送方式不符，請重新填寫', 409);
  // 綠界物流 collects the money only at a C2C pickup store (not 黑貓 / 郵局), at most NT$20,000.
  const codSubtype = cod && delivery && delivery.destination === 'store' ? Q.ecpaySubtype(delivery) : null;
  if (cod && !(codSubtype && require('./ecpay-logistics').isStore(codSubtype)))
    V.fail('SKU_COD_DELIVERY_INVALID', '超商取貨付款只能搭配超商取貨（7-11 / 全家 / 萊爾富）', 409);
  const original = codec.read(input.quoteToken);
  Q.assertCalculationVersion(original,policy);
  const q = await Q.quote(
    c,
    owner,
    // 優惠券: the coupon of the confirmed quote, checked again under a lock so its limits are counted once.
    { recipient: input.recipient, previousQuoteToken: input.quoteToken, ...(methods ? { deliveryCode: input.deliveryCode } : {}), ...(original.couponRequest ? { coupon: original.couponRequest } : {}) },
    { codec, policy, authVersion, couponLock: !!original.couponRequest },
  );
  if (
    q.status !== 200 ||
    q.result.requiresConfirmation ||
    q.result.blockers.length ||
    !q.result.quoteToken
  )
    V.fail('SKU_PRICE_OR_POLICY_CHANGED', q.result.couponRejected ? q.result.couponRejected.message + '，請重新確認金額' : '價格、庫存或配送已變更，請重新報價', 409);
  if (
    original.ownerId !== owner ||
    original.buyerId !== owner ||
    V.digest(original.lines.map((x) => ({ skuId: x.skuId, quantity: x.quantity }))) !==
      V.digest(input.items)
  )
    V.fail('SKU_QUOTE_OWNER_MISMATCH', '報價與購買會員或規格不同', 403);
  const snapshots = [];
  for (const l of q.result.lines) {
    const [[profileRow]] = await c.query(
      'SELECT fulfillment_profile FROM product_families WHERE id=CAST(? AS UNSIGNED)',
      [l.familyId],
    );
    const shippingProfile = json(profileRow?.fulfillment_profile);
    if (
      !shippingProfile ||
      Object.keys(shippingProfile).some(
        (k) => !['kind', 'temperature', 'policyVersion'].includes(k),
      )
    )
      V.fail('SKU_DELIVERY_NOT_APPROVED', '含有未核准的配送條件，停止成單', 409);
    const f = await C.family(c, l.familyId, { quantityPreviewLimit: policy.maxQuantity }),
      s = f.skus.find((x) => x.skuId === l.skuId);
    if (!s || f.productKind !== 'fixed_physical' || l.fulfillmentKind !== 'shipping')
      V.fail('SKU_KIND_BLOCKED', '目前只接受實體 SKU', 409);
    snapshots.push({
      line: l,
      family: f,
      sku: s,
      snapshot: {
        schemaVersion: 1,
        familyId: f.familyId,
        name: f.name,
        skuId: s.skuId,
        code: s.code,
        label: s.label,
        options: s.options,
        familyVersion: f.version,
        skuVersion: s.skuVersion,
        regularPrice: s.regularPrice,
        memberPrice: s.memberPrice ?? s.regularPrice,
        unitPrice: l.unitPrice,
        // 行銷活動 (schema 055): a line priced by a promotion names it; refunds and reports read it from here.
        priceBasis: l.promotion ? 'promotion' : buyer.member ? 'member' : 'regular',
        ...(l.promotion ? { promotion: { id: l.promotion.promotionId, name: l.promotion.name, percentOff: l.promotion.percentOff } } : {}),
        eligibility: { source: buyer.member ? 'database_active_member' : 'guest_checkout', buyerId: owner },
        division: f.division,
        group: f.group,
        category: f.category,
        productKind: f.productKind,
        fulfillmentKind: 'shipping',
        shipping: { policyVersion: policy.version, fee: q.result.shippingFee, ...(q.result.delivery ? { delivery: q.result.delivery } : {}) },
        // 滿額優惠 of the whole order (its discount is already spread into each line's paid amount).
        ...(q.result.threshold ? { orderPromotion: q.result.threshold } : {}),
        // 優惠券 of the whole order (its discount is spread into each line's paid amount like 滿額).
        ...(q.result.coupon ? { orderCoupon: q.result.coupon } : {}),
        // 滿額贈 (075) of the whole order: packed with it, never priced or refunded.
        ...(q.result.gift ? { orderGift: q.result.gift } : {}),
        imageUrl: s.imageUrl || f.imageUrl,
      },
    });
  }
  const M = require('./money');
  // 優惠組合 of the order, and what this line's share of them was (already in its paid amount).
  if (q.result.combos) snapshots.forEach(({ snapshot }, i) => {
    snapshot.orderCombos = q.result.combos;
    if (M.parseMoneyToCents(q.result.comboLines[i]) > 0n) snapshot.comboDiscount = q.result.comboLines[i];
  });
  let expectedTotal = M.sumMoney([
    ...snapshots.map(({ line }) => M.multiplyMoney(line.unitPrice, line.quantity)), q.result.shippingFee,
  ]);
  let pricingSnapshot=q.result.pricing;
  // 優惠組合: the same combos as the confirmed quote, or the buyer confirms again.
  if(V.digest(q.result.combos||null)!==V.digest(original.combos||null)||V.digest(q.result.comboLines||null)!==V.digest(original.comboLines||null))V.fail('SKU_ORDER_TOTAL_MISMATCH','組合優惠已變更，請重新確認金額',409);
  if(V.digest(q.result.gift||null)!==V.digest(original.gift||null))V.fail('SKU_ORDER_TOTAL_MISMATCH','滿額贈品已變更，請重新確認',409);
  if(q.result.comboLines&&q.result.comboLines.length!==snapshots.length)V.fail('SKU_ORDER_TOTAL_MISMATCH','組合優惠快照不完整',503);
  if(V.digest(q.result.coupon||null)!==V.digest(original.coupon||null)||(original.couponRequest&&!q.couponApplied))V.fail('SKU_ORDER_TOTAL_MISMATCH',q.result.couponRejected?q.result.couponRejected.message+'，請重新確認金額':'優惠券已變更，請重新確認金額',409);
  if(policy.releaseVersion){const pricing=require('./commerce-policy').pricing(snapshots.map(({line})=>M.multiplyMoney(line.unitPrice,line.quantity)),q.result.shippingFee,policy.discountBps||0,q.result.threshold?M.parseMoneyToCents(q.result.threshold.discount):0n,q.result.comboLines?q.result.comboLines.map(x=>M.parseMoneyToCents(x)):null,q.couponApplied?q.couponApplied.discountCents:0n);if(V.digest(q.result.threshold||null)!==V.digest(original.threshold||null))V.fail('SKU_ORDER_TOTAL_MISMATCH','滿額優惠已變更，請重新確認金額',409);if(V.digest(pricing)!==V.digest(q.result.pricing)||V.digest(pricing)!==V.digest(original.pricing))V.fail('SKU_ORDER_TOTAL_MISMATCH','折扣或進位快照不符',503);pricingSnapshot=pricing;expectedTotal=pricing.total;}
  if(policy.releaseVersion&&(!Array.isArray(pricingSnapshot.itemPaidAmounts)||pricingSnapshot.itemPaidAmounts.length!==snapshots.length))V.fail('SKU_ORDER_TOTAL_MISMATCH','商品折後金額快照不完整',503);
  if (expectedTotal !== Cart.money(q.result.total))
    V.fail('SKU_ORDER_TOTAL_MISMATCH', 'Order lines and shipping do not match the server quote', 503);
  if (cod && Number(q.result.total) > require('./payment-settings').COD_MAX)
    V.fail('SKU_COD_AMOUNT_TOO_HIGH', '超商取貨付款的金額上限為 NT$20,000，請改用其他付款方式', 409);
  if (cod) {
    const PS = require('./payment-settings');
    if ((await PS.codReturns(c, { userId: owner, phone: input.recipient.phone, email: input.receiverEmail })) >= PS.COD_RETURN_LIMIT)
      V.fail('SKU_COD_BLOCKED', PS.COD_BLOCKED_MESSAGE, 409);
  }
  // Decimal strings are bound to existing DECIMAL columns; no historical amounts are rewritten.
  const a = input.recipient;
  const [order] = await c.query(
    "INSERT INTO orders (user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,payment_method,order_status,payment_status) VALUES (?,?,?,?,?,?,?,?,'未付款')",
    [
      owner,
      a.name,
      a.phone,
      input.receiverEmail,
      delivery?.destination === 'store'
        ? `${delivery.label}｜${a.storeName}（門市 ${a.storeId}）${a.storeAddress}`.slice(0, 255)
        : a.postalCode + ' ' + a.city + a.district + a.address,
      Cart.money(q.result.total),
      input.paymentMethod,
      input.paymentMethod === 'bank_transfer' ? '待付款' : '已成立',
    ],
  );
  const orderId = V.id(String(order.insertId), 'sku');
  // 綠界物流: keep the receiver and the store (or zip + address) the parcel will be booked with.
  const ecpay = delivery ? Q.ecpaySubtype(delivery) : null;
  if (ecpay) await require('./ecpay-orders').recordAtCheckout(c, orderId, ecpay, a);
  let releaseTerms;
  // 點數贈點 (members): pinned on the order now, so later edits of the promotion never change what this order earns.
  const bonus=policy.releaseVersion&&buyer.member?require('./promotion-engine').bestBonus(await require('./promotion-engine').activeBonuses(c),M.parseMoneyToCents(pricingSnapshot.subtotal)):null;
  if(policy.releaseVersion)releaseTerms=await require('./commerce-orders').record(c,{orderId,kind:'physical',pricing:pricingSnapshot,bonus});
  if(q.result.gift)await require('./order-gifts').record(c,orderId,q.result.gift);
  if(q.couponApplied)await require('./coupons').record(c,{orderId,owner,applied:q.couponApplied,discountCents:pricingSnapshot.couponDiscount?M.parseMoneyToCents(pricingSnapshot.couponDiscount):0n});
  else await require('./points-earn-policy').captureForNewOrder(c, orderId);
  for (const [itemIndex,{ line: l, snapshot: s }] of snapshots.entries()) {
    const p = products.get(l.skuId),
      before = V.integer(Number(p.stock)),
      after = before - l.quantity,
      next = V.increment(String(p.stock_version));
    const [stock] = await c.query(
      'UPDATE products SET stock=stock-?,stock_version=stock_version+1 WHERE id=? AND stock>=? AND stock_version=?',
      [l.quantity, l.skuId, l.quantity, String(p.stock_version)],
    );
    if (stock.affectedRows !== 1) V.fail('SKU_STOCK_CONFLICT', '庫存不足或版本已變更', 409);
    const [item] = await c.query(
      'INSERT INTO order_items (order_id,product_id,quantity,price,goods_paid_snapshot,snapshot_version,family_id_snapshot,product_name_snapshot,sku_code_snapshot,sku_label_snapshot,family_version_snapshot,sku_version_snapshot,regular_price_snapshot,member_price_snapshot,price_basis,product_snapshot) VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?)',
      [
        orderId,
        l.skuId,
        l.quantity,
        l.unitPrice,
        policy.releaseVersion ? pricingSnapshot.itemPaidAmounts[itemIndex] : null,
        s.familyId,
        s.name,
        s.code,
        s.label,
        s.familyVersion,
        s.skuVersion,
        s.regularPrice,
        s.memberPrice,
        s.priceBasis,
        JSON.stringify(s),
      ],
    );
    await movement(c, {
      skuId: l.skuId,
      type: 'sale',
      delta: -l.quantity,
      before,
      after,
      next,
      itemId: V.id(String(item.insertId), 'sku'),
      event: `sku-order:${orderId}:sale:${l.skuId}`,
      r,
      owner,
    });
  }
  await require('./in-app-notifications').enqueueNotification(
    c,
    {
      userId: Number(owner),
      kind: 'order_created',
      reference: orderId,
      eventKey: 'order:' + orderId + ':created',
    },
    notificationEnv,
  );
  await c.query('DELETE FROM cart_item WHERE user_id=?', [owner]);
  return finish(c, r, {
    orderId,
    total: q.result.total,
    ...(releaseTerms?releaseTerms:{}),
    orderStatus: input.paymentMethod === 'bank_transfer' ? '待付款' : '已成立',
    paymentStatus: '未付款',
    stockDeducted: true,
  });
}
async function movement(c, { skuId, type, delta, before, after, next, itemId, event, r, owner }) {
  await c.query(
    'INSERT INTO sku_inventory_movements(product_id,movement_type,delta,stock_before,stock_after,stock_version_after,order_item_id,event_key,request_hash,actor_user_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
    [
      skuId,
      type,
      delta,
      before,
      after,
      next,
      itemId,
      event,
      r.hash,
      owner,
      type === 'sale' ? 'SKU cash order' : 'Unpaid cash order cancellation',
    ],
  );
}
async function detail(c, owner, id) {
  await Cart.actor(c, owner);
  id = V.id(id, 'sku');
  const [[o]] = await c.query('SELECT * FROM orders WHERE id=? AND user_id=?', [id, owner]);
  if (!o) V.fail('SKU_ORDER_NOT_FOUND', '找不到訂單', 404);
  const [items] = await c.query(
    'SELECT * FROM order_items WHERE order_id=? ORDER BY product_id,id',
    [id],
  );
  const { points_earn_policy: _internalEarnPolicy, ...orderDto } = o;
  return {
    ...orderDto,
    orderId: String(o.id),
    items: items.map((i) => ({
      orderItemId: String(i.id),
      skuId: String(i.product_id),
      quantity: i.quantity,
      unitPrice: Cart.money(i.price),
      snapshot: i.snapshot_version === 1 ? json(i.product_snapshot) : null,
      snapshotStatus: i.snapshot_version === 1 ? 'captured' : 'legacy_unknown',
    })),
  };
}
async function cancel(c, owner, id, body, { key, notificationEnv = {},systemExpiry=false,expiryAt=new Date(),systemReturn=false }) {
  owner = V.id(String(owner), 'actor');
  id = V.id(id, 'sku');
  V.fields(body, ['reason']);
  const reason = V.text(body.reason, 200),
    r = await request(c, owner, key, { orderId: id, reason }, 'cancel');
  if(systemReturn){}// 超商取貨付款 parcel returned unclaimed (綠界物流 status): no member action and no payment deadline.
  else if(!systemExpiry)await Cart.actor(c, owner);
  else{const [[t]]=await c.query('SELECT t.reported_at'+require('./commerce-store').dateColumns('t',['payment_due_at'])+' FROM commerce_order_terms t WHERE order_id=? FOR UPDATE',[id]);if(!t||t.reported_at||new Date(require('./commerce-policy').fromSql(t.payment_due_at))>expiryAt)V.fail('EXPIRY_NOT_ALLOWED','訂單尚不可逾期取消',409);}
  if (r.result) return { ...r.result, replayed: true };
  const [[o]] = await c.query('SELECT * FROM orders WHERE id=? AND user_id=? FOR UPDATE', [
    id,
    owner,
  ]);
  if (!o) V.fail('SKU_ORDER_NOT_FOUND', '找不到訂單', 404);
  if (systemReturn ? o.payment_method !== 'cash_on_delivery' || o.payment_status !== '未付款' || !['已成立', '已出貨', '已取消'].includes(o.order_status)
    : o.payment_method === 'points' ||
    o.payment_status !== '未付款' ||
    !['待付款', '已成立', '已取消'].includes(o.order_status)
  )
    V.fail('SKU_CANCEL_NOT_APPROVED', '已付款、出貨或特殊訂單請由客服處理，不提供退款', 409);
  if (o.order_status === '已取消')
    return finish(c, r, { orderId: id, cancelled: true, refunded: false });
  // 超商取貨付款: once the parcel is booked the member cannot cancel here (the parcel would still travel).
  if (!systemReturn && o.payment_method === 'cash_on_delivery') {
    const [[l]] = await c.query('SELECT logistics_id FROM order_logistics WHERE order_id=? FOR UPDATE', [id]);
    if (l?.logistics_id) V.fail('SKU_CANCEL_NOT_APPROVED', '包裹已建立物流單，請聯絡客服取消', 409);
  }
  const [items] = await c.query(
    'SELECT * FROM order_items WHERE order_id=? ORDER BY product_id,id',
    [id],
  );
  if (!items.length || items.some((i) => i.snapshot_version !== 1 || !i.product_snapshot))
    V.fail('SKU_LEGACY_CANCEL_REVIEW', '舊訂單無完整 SKU 快照，請由客服覆核', 409);
  for (const skuId of sorted(items.map((i) => String(i.product_id)))) {
    const [[p]] = await c.query(
      'SELECT p.*,CAST(p.family_id AS CHAR) AS family_id,CAST(p.sku_version AS CHAR) AS sku_version,CAST(p.stock_version AS CHAR) AS stock_version FROM products p WHERE p.id=? FOR UPDATE',
      [skuId],
    );
    if (!p) V.fail('SKU_CANCEL_DATA_INVALID', '原 SKU 不存在，停止回補', 409);
    for (const i of items.filter((x) => String(x.product_id) === skuId)) {
      const s = json(i.product_snapshot);
      if (
        s.skuId !== skuId ||
        s.productKind !== 'fixed_physical' ||
        s.fulfillmentKind !== 'shipping'
      )
        V.fail('SKU_CANCEL_DATA_INVALID', '原訂單規格與 SKU 不符', 409);
      const before = V.integer(Number(p.stock)),
        quantity = V.integer(i.quantity, 1),
        after = V.integer(before + quantity),
        next = V.increment(String(p.stock_version));
      const [changed] = await c.query(
        'UPDATE products SET stock=stock+?,stock_version=stock_version+1 WHERE id=? AND stock_version=?',
        [quantity, skuId, String(p.stock_version)],
      );
      if (changed.affectedRows !== 1) V.fail('SKU_STOCK_CONFLICT', '原 SKU 庫存版本已變更', 409);
      await movement(c, {
        skuId,
        type: 'legacy_cancel',
        delta: quantity,
        before,
        after,
        next,
        itemId: String(i.id),
        event: `sku-order:${id}:cancel:${i.id}`,
        r,
        owner,
      });
      p.stock = after;
      p.stock_version = next;
    }
  }
  await c.query(
    "UPDATE orders SET order_status='已取消',cancel_reason=?,cancelled_at=NOW() WHERE id=?",
    [reason, id],
  );
  // 優惠券: cancelled before payment (checked above), so the coupon is given back.
  if (items.some((i) => json(i.product_snapshot)?.orderCoupon)) await require('./coupons').release(c, id);
  if (items.some((i) => json(i.product_snapshot)?.orderGift)) await require('./order-gifts').release(c, id);
  await require('./in-app-notifications').enqueueNotification(
    c,
    {
      userId: Number(owner),
      kind: 'order_cancelled',
      reference: id,
      eventKey: 'order:' + id + ':cancelled',
    },
    notificationEnv,
  );
  return finish(c, r, { orderId: id, cancelled: true, refunded: false });
}
async function schema(c) {
  await Cart.schema(c);
  const [cols] = await c.query(
    "SELECT COLUMN_NAME,COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='order_items'",
  );
  const required = {
    snapshot_version: 'smallint unsigned',
    family_id_snapshot: 'bigint unsigned',
    product_name_snapshot: 'varchar(100)',
    sku_code_snapshot: 'varchar(64)',
    sku_label_snapshot: 'varchar(80)',
    family_version_snapshot: 'bigint unsigned',
    sku_version_snapshot: 'bigint unsigned',
    regular_price_snapshot: 'decimal(12,2)',
    member_price_snapshot: 'decimal(12,2)',
    price_basis: 'varchar(20)',
    product_snapshot: 'json',
  };
  for (const [name, type] of Object.entries(required))
    if (!cols.some((x) => x.COLUMN_NAME === name && x.COLUMN_TYPE === type))
      V.fail('SKU_ORDER_SCHEMA_NOT_READY', '022 訂單快照尚未核對', 503);
  const [checks] = await c.query(
    'SELECT CONSTRAINT_NAME,CONSTRAINT_TYPE,ENFORCED FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()',
  );
  if (!checks.some((x) => x.CONSTRAINT_NAME === 'chk_sku_order_snapshot' && x.ENFORCED === 'YES'))
    V.fail('SKU_ORDER_SCHEMA_NOT_READY', '訂單快照約束尚未驗證', 503);
  const [movementCols] = await c.query(
    "SELECT COLUMN_NAME,COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='sku_inventory_movements'",
  );
  for (const [column, type] of Object.entries({
    order_item_id: 'int',
    actor_user_id: 'int',
    movement_type: 'varchar(32)',
    request_hash: 'char(64)',
  }))
    if (!movementCols.some((x) => x.COLUMN_NAME === column && x.COLUMN_TYPE === type))
      V.fail('SKU_ORDER_SCHEMA_NOT_READY', '庫存稽核 FK 型別尚未核對', 503);
  for (const name of [
    'fk_sku_inventory_product',
    'fk_sku_inventory_item',
    'fk_sku_inventory_actor',
    'chk_sku_inventory_kind',
  ])
    if (
      !checks.some(
        (x) =>
          x.CONSTRAINT_NAME === name && (x.CONSTRAINT_TYPE !== 'CHECK' || x.ENFORCED === 'YES'),
      )
    )
      V.fail('SKU_ORDER_SCHEMA_NOT_READY', '庫存稽核關聯或約束尚未核對', 503);
}
module.exports = { create, cancel, lookup, detail, lockCatalog, schema };
