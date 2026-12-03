'use strict';
// D2-E caller-owned adapter. Reuses unchanged P1 FEFO/ledger and original tables.
const crypto = require('node:crypto'),
  V = require('./sku-validation'),
  P = require('./points-repository'),
  Cash = require('./sku-orders'),
  Cart = require('./sku-cart'),
  Legacy = require('./points-redemption');
const json = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
const version = (x) => {
  if (typeof x !== 'string' || !/^(0|[1-9]\d*)$/.test(x) || BigInt(x) > 18446744073709551615n)
    V.fail('SKU_OFFER_VERSION_INVALID', 'Offer 版本無效');
  return x;
};
const n = (x) => {
  if (!/^(0|[1-9]\d*)$/.test(String(x)) || !Number.isSafeInteger(Number(x)))
    V.fail('SKU_OFFER_DATA_INVALID', 'Offer 數值無法驗證', 503);
  return Number(x);
};
const money = (x) => Cart.money(x);
function instant(x) {
  if (x == null) return null;
  const d =
    x instanceof Date ? x : new Date(/^\d{4}-\d\d-\d\d /.test(x) ? x.replace(' ', 'T') + 'Z' : x);
  if (!Number.isFinite(d.getTime())) V.fail('SKU_OFFER_DATE_INVALID', 'Invalid offer date', 503);
  return d.toISOString();
}
function offerDigest(o) {
  return V.digest({
    ...o,
    starts_at: instant(o.starts_at),
    ends_at: instant(o.ends_at),
    updated_at: instant(o.updated_at),
  });
}
const codec = (key) =>
  require('./sku-quote').codec(
    Buffer.from(crypto.hkdfSync('sha256', key, 'sku-points', 'points-confirmation-v1', 32)),
  );
const select = `SELECT p.id AS sku_id,CAST(p.family_id AS CHAR) AS family_id,p.product_code,p.variant_label,p.options_json,p.status AS sku_status,p.stock,p.price,p.member_price,p.catalog_visibility,p.fulfillment_type,CAST(p.sku_version AS CHAR) AS sku_version,CAST(p.stock_version AS CHAR) AS stock_version,f.name,f.product_kind,f.status AS family_status,CAST(f.version AS CHAR) AS family_version,f.fulfillment_profile,CAST(f.category_id AS CHAR) AS category_id,c.name AS category_name,CAST(c.group_id AS CHAR) AS group_id,g.name AS group_name,d.code AS division,d.is_active AS division_active,d.show_in_nav,c.is_active AS category_active,g.is_active AS group_active,CAST(CASE WHEN im.status='attached' THEN im.id ELSE main.id END AS CHAR) AS asset_id,main.status AS main_status FROM products p JOIN product_families f ON f.id=p.family_id AND p.category_id=f.category_id JOIN product_categories c ON c.id=f.category_id AND c.division_id=f.division_id JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=f.division_id JOIN business_divisions d ON d.id=f.division_id JOIN product_media_assets main ON main.id=f.main_asset_id LEFT JOIN product_media_assets im ON im.id=p.variant_asset_id`;
async function metadata(c, skuId, { admin = false } = {}) {
  skuId = V.id(skuId, 'sku');
  const [[p]] = await c.query(select + ' WHERE p.id=?', [skuId]);
  if (!p) V.fail('SKU_POINTS_NOT_FOUND', '找不到點數 SKU', 404);
  if (p.product_kind !== 'fixed_physical' || p.fulfillment_type !== 'physical')
    V.fail('SKU_SERVICE_POINTS_FORBIDDEN', '療程及套票不可使用點數兌換', 409);
  if (p.catalog_visibility !== 'points_only')
    V.fail('SKU_POINTS_CHANNEL_BLOCKED', '只接受 points_only SKU，雙通路尚未核准', 409);
  if (
    !admin &&
    (p.family_status !== 'active' ||
      p.main_status !== 'attached' ||
      ![p.division_active, p.category_active, p.group_active, p.show_in_nav].every(
        (x) => n(x) === 1,
      ) ||
      !['beauty', 'food', 'agriculture'].includes(p.division))
  )
    V.fail('SKU_POINTS_NOT_FOUND', '商品或分類未公開', 404);
  V.id(p.family_id);
  V.version(p.sku_version);
  V.spec(json(p.options_json));
  money(p.price);
  if (
    p.member_price !== null &&
    p.member_price !== undefined &&
    Number(money(p.member_price)) > Number(money(p.price))
  )
    V.fail('SKU_OFFER_DATA_INVALID', '參考價格異常', 503);
  return p;
}
async function offer(c, id, lock = false) {
  const [[o]] = await c.query(
    'SELECT *,CAST(offer_version AS CHAR) AS offer_version FROM points_redemption_items WHERE product_id=?' +
      (lock ? ' FOR UPDATE' : ''),
    [V.id(id, 'sku')],
  );
  return o || null;
}
function dto(p, o) {
  return {
    offerId: String(p.sku_id),
    skuId: String(p.sku_id),
    familyId: p.family_id,
    name: p.name,
    label: p.variant_label,
    code: p.product_code,
    options: json(p.options_json),
    division: p.division,
    category: { id: p.category_id, name: p.category_name },
    group: { id: p.group_id, name: p.group_name },
    productKind: p.product_kind,
    fulfillmentKind: 'shipping',
    catalogVisibility: p.catalog_visibility,
    skuStatus: p.sku_status,
    familyVersion: p.family_version,
    skuVersion: p.sku_version,
    stockVersion: p.stock_version,
    inStock: n(p.stock) > 0,
    imageUrl:
      p.main_status === 'attached' &&
      p.asset_id &&
      o?.status === 'active' &&
      p.sku_status === 'active'
        ? '/api/v2/points-mall/assets/' + p.asset_id
        : null,
    offerVersion: o ? version(o.offer_version) : null,
    pointsEach: o ? n(o.points_cost) : null,
    perOrderLimit: o ? n(o.per_order_limit) : null,
    memberLimitUnit: o?.member_limit_unit ?? null,
    perMemberLimit: o?.per_member_limit == null ? null : n(o.per_member_limit),
    memberLimitScope: o?.member_limit_scope ?? null,
    status: o?.status ?? 'unconfigured',
    shippingMode: o ? Legacy.modeOf(o.shipping_mode) : 'restricted',
    startsAt: o?.starts_at ? instant(o.starts_at) : null,
    endsAt: o?.ends_at ? instant(o.ends_at) : null,
    submissionEnabled: false,
  };
}
async function list(c, { admin = false, before } = {}) {
  if (before) V.id(before);
  const [ids] = await c.query(
    `SELECT DISTINCT CAST(f.id AS CHAR) AS family_id,f.id AS ordering_id FROM product_families f JOIN products p ON p.family_id=f.id WHERE f.product_kind='fixed_physical' AND p.catalog_visibility='points_only'${admin ? '' : " AND f.status='active'"}${before ? ' AND f.id<CAST(? AS UNSIGNED)' : ''} ORDER BY f.id DESC LIMIT 41`,
    before ? [before] : [],
  );
  const families = [];
  for (const { family_id } of ids.slice(0, 40)) {
    const [rows] = await c.query(
      "SELECT id FROM products WHERE family_id=CAST(? AS UNSIGNED) AND catalog_visibility='points_only' ORDER BY sort_order,id",
      [family_id],
    );
    const skus = [];
    for (const r of rows) {
      try {
        const p = await metadata(c, String(r.id), { admin });
        skus.push(dto(p, await offer(c, String(r.id))));
      } catch (e) {
        if (e.status === 404) continue;
        throw e;
      }
    }
    if (skus.length) families.push({ familyId: family_id, name: skus[0].name, skus });
  }
  return {
    items: families,
    nextCursor: ids.length > 40 ? ids[39].family_id : null,
    submissionEnabled: false,
  };
}
function input(b) {
  V.fields(b, [
    'skuId',
    'quantity',
    'addressId',
    'addressVersion',
    'expectedOfferVersion',
    'confirmationToken',
  ]);
  return {
    skuId: V.id(b.skuId, 'sku'),
    quantity: V.integer(b.quantity, 1, 99),
    addressId: V.id(b.addressId),
    addressVersion: V.version(b.addressVersion),
    expectedOfferVersion: V.version(b.expectedOfferVersion),
    ...(b.confirmationToken === undefined
      ? {}
      : { confirmationToken: V.text(b.confirmationToken, 60000) }),
  };
}
async function preview(
  c,
  owner,
  b,
  {
    now = new Date(),
    policyVersion,
    codec: tokens,
    ttlSeconds,
    authVersion = 0,
    lock = false,
    clock = null,
  } = {},
) {
  const i = input(b);
  owner = V.id(String(owner), 'actor');
  await Cart.actor(c, owner);
  const p = await metadata(c, i.skuId),
    o = await offer(c, i.skuId, lock);
  if (!o || String(o.offer_version) !== i.expectedOfferVersion)
    V.fail('SKU_OFFER_CHANGED', 'Offer 已更新，請重新確認', 409);
  const d = dto(p, o),
    blocks = [];
  if (version(o.offer_version) === '0' || o.status !== 'active' || p.sku_status !== 'active')
    blocks.push('OFFER_INACTIVE');
  if (i.quantity > n(o.per_order_limit)) blocks.push('PER_ORDER_LIMIT');
  const at = now.getTime();
  if (!Number.isFinite(at)) V.fail('SKU_TIME_INVALID', '伺服器時間無效', 503);
  if (
    (o.starts_at && Date.parse(instant(o.starts_at)) > at) ||
    (o.ends_at && Date.parse(instant(o.ends_at)) <= at)
  )
    blocks.push('OFFER_PERIOD_CLOSED');
  const delivery = Legacy.shipping(o);
  if (delivery.blocker) blocks.push(delivery.blocker);
  const profile = json(p.fulfillment_profile);
  if (
    !policyVersion ||
    !profile ||
    profile.kind !== 'shipping' ||
    profile.temperature !== 'ambient' ||
    profile.policyVersion !== policyVersion ||
    Object.keys(profile).some((x) => !['kind', 'temperature', 'policyVersion'].includes(x))
  )
    blocks.push('SHIPPING_POLICY_UNDECIDED');
  if (n(p.stock) < i.quantity) blocks.push('OUT_OF_STOCK');
  if (
    o.member_limit_scope !== 'sku_lifetime' ||
    !['requests', 'units', 'unlimited'].includes(o.member_limit_unit) ||
    (o.member_limit_unit !== 'unlimited' &&
      (!Number.isInteger(o.per_member_limit) || o.per_member_limit < 1))
  )
    blocks.push('MEMBER_LIMIT_POLICY_UNDECIDED');
  const [[used]] = await c.query(
    'SELECT CAST(COUNT(*) AS CHAR) AS requests,CAST(COALESCE(SUM(quantity),0) AS CHAR) AS units FROM points_redemption_orders WHERE user_id=? AND product_id=?',
    [owner, i.skuId],
  );
  if (
    o.member_limit_unit !== 'unlimited' &&
    ['requests', 'units'].includes(o.member_limit_unit) &&
    n(used[o.member_limit_unit]) + (o.member_limit_unit === 'requests' ? 1 : i.quantity) >
      n(o.per_member_limit)
  )
    blocks.push('MEMBER_LIMIT');
  const [[raw]] = await c.query(
    'SELECT *,CAST(version AS CHAR) AS address_version FROM member_addresses WHERE user_id=? AND id=?' +
      (lock ? ' FOR SHARE' : ''),
    [owner, i.addressId],
  );
  if (!raw) V.fail('SKU_POINTS_ADDRESS_NOT_FOUND', '找不到您的收件地址', 404);
  if (raw.address_version !== i.addressVersion)
    V.fail('SKU_POINTS_ADDRESS_CHANGED', '收件地址版本已變更', 409);
  if (lock && clock) {
    now = clock();
    const after = now.getTime();
    if (!Number.isFinite(after)) V.fail('SKU_TIME_INVALID', 'Invalid clock', 503);
    if (
      (o.starts_at && Date.parse(instant(o.starts_at)) > after) ||
      (o.ends_at && Date.parse(instant(o.ends_at)) <= after)
    )
      blocks.push('OFFER_PERIOD_CLOSED');
  }
  const address = require('./member-validation').address({
    recipientName: raw.recipient_name,
    phone: raw.phone,
    county: raw.county,
    district: raw.district,
    postalCode: raw.postal_code,
    detail: raw.address_detail,
    dataVersion: raw.address_data_version,
  });
  const summary = await P.getSummary(c, Number(owner), { now });
  const each = P.parsePoints(n(o.points_cost)),
    need = P.parsePoints(each * i.quantity);
  if (summary.debt > 0) blocks.push('POINTS_DEBT');
  if (summary.available < need) blocks.push('POINTS_INSUFFICIENT');
  const envelope = {
    mode: 'points-sku-v2',
    ownerId: owner,
    authVersion,
    skuId: i.skuId,
    quantity: i.quantity,
    offerVersion: i.expectedOfferVersion,
    offerDigest: offerDigest(o),
    familyVersion: p.family_version,
    skuVersion: p.sku_version,
    specDigest: V.digest(json(p.options_json)),
    addressId: i.addressId,
    addressVersion: i.addressVersion,
    addressDigest: V.digest(address),
    points: need,
    policyVersion,
  };
  let confirmationToken = null;
  if (
    !blocks.length &&
    tokens &&
    Number.isInteger(ttlSeconds) &&
    ttlSeconds > 0 &&
    ttlSeconds <= 3600
  )
    confirmationToken = tokens.issue(envelope, ttlSeconds);
  return {
    item: d,
    quantity: i.quantity,
    pointsRequired: need,
    available: summary.available,
    estimatedRemaining: Math.max(0, summary.available - need),
    address,
    blockers: blocks,
    confirmationToken,
    submissionEnabled: false,
    _envelope: envelope,
    _product: p,
    _offer: o,
    _now: now,
  };
}
const publicPreview = (p) =>
  Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith('_')));
async function request(c, scope, key, body) {
  key = V.requestKey(key);
  const hash = V.digest(body);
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
    V.fail('SKU_POINTS_IDEMPOTENCY_CONFLICT', '同鍵不可對應不同內容', 409);
  if (!inserted && !r.result_json) V.fail('SKU_POINTS_UNRESOLVED', '原結果尚未確認', 503);
  return { scope, key, hash, result: r.result_json ? json(r.result_json) : null };
}
async function finish(c, r, result) {
  const [saved] = await c.query(
    'UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?',
    [JSON.stringify(result), r.scope, r.key],
  );
  if (saved.affectedRows !== 1) V.fail('SKU_POINTS_RESULT_UNSAVED', '兌換結果未能保存', 503);
  return result;
}
async function redeem(c, owner, body, key, settings) {
  if (settings.isolationLevel !== 'READ COMMITTED')
    V.fail('SKU_POINTS_ISOLATION_REQUIRED', '需要專用 RC 短交易', 503);
  owner = V.id(String(owner), 'actor');
  const i = input(body);
  if (!i.confirmationToken)
    V.fail('SKU_POINTS_CONFIRMATION_REQUIRED', '請先確認 Offer 與點數', 409);
  const r = await request(c, 'points-sku-v2:' + owner, key, { canonicalVersion: 1, owner, ...i });
  await Cart.actor(c, owner, true);
  if (r.result) return { ...r.result, replayed: true };
  await P.lockAccount(c, Number(owner));
  const products = await Cash.lockCatalog(c, [i.skuId]);
  const clock = settings.clock || (()=>new Date()), now = clock();
  const q = await preview(c, owner, i, { ...settings, clock, now, lock: true });
  if (q.blockers.length) V.fail(q.blockers[0], '目前無法兌換，請核對點數 / SKU / Offer / 配送', 409);
  const confirmed = settings.codec.read(i.confirmationToken);
  for (const [k, v] of Object.entries(q._envelope))
    if (V.digest(confirmed[k] ?? null) !== V.digest(v))
      V.fail('SKU_POINTS_CONFIRMATION_CHANGED', '規格、Offer 或地址已變更，請重新確認', 409);
  const p = q._product,
    o = q._offer,
    a = q.address;
  const [[u]] = await c.query('SELECT email FROM users WHERE id=?', [owner]);
  const [order] = await c.query(
    "INSERT INTO orders(user_id,receiver_name,receiver_phone,receiver_email,receiver_address,receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version,total_amount,payment_method,order_status,payment_status) VALUES(?,?,?,?,?,?,?,?,?,?,0,'points','已成立','未付款')",
    [
      owner,
      a.recipientName,
      a.phone,
      require('./member-validation').email(u?.email),
      require('./member-validation').fullAddress(a),
      a.county,
      a.district,
      a.postalCode,
      a.detail,
      a.dataVersion,
    ],
  );
  const orderId = V.id(String(order.insertId), 'sku');
  const snapshot = {
    schemaVersion: 1,
    familyId: p.family_id,
    skuId: i.skuId,
    name: p.name,
    label: p.variant_label,
    code: p.product_code,
    options: json(p.options_json),
    familyVersion: p.family_version,
    skuVersion: p.sku_version,
    division: p.division,
    category: { id: p.category_id, name: p.category_name },
    group: { id: p.group_id, name: p.group_name },
    offerId: i.skuId,
    offerVersion: i.expectedOfferVersion,
    pointsEach: n(o.points_cost),
    quantity: i.quantity,
    pointsSpent: q.pointsRequired,
    regularPrice: money(p.price),
    memberPrice: money(p.member_price ?? p.price),
    unitPrice: '0.00',
    priceBasis: 'points',
    productKind: 'fixed_physical',
    fulfillmentKind: 'shipping',
    shipping: {
      mode: 'free',
      fee: 0,
      paymentStatus: 'not_required',
      policyVersion: settings.policyVersion,
    },
    recipient: a,
  };
  const [item] = await c.query(
    'INSERT INTO order_items (order_id,product_id,quantity,price,snapshot_version,family_id_snapshot,product_name_snapshot,sku_code_snapshot,sku_label_snapshot,family_version_snapshot,sku_version_snapshot,regular_price_snapshot,member_price_snapshot,price_basis,product_snapshot) VALUES (?,?,?,0,1,?,?,?,?,?,?,?,?,?,?)',
    [
      orderId,
      i.skuId,
      i.quantity,
      p.family_id,
      p.name,
      p.product_code,
      p.variant_label,
      p.family_version,
      p.sku_version,
      snapshot.regularPrice,
      snapshot.memberPrice,
      'points',
      JSON.stringify(snapshot),
    ],
  );
  const itemId = V.id(String(item.insertId), 'sku');
  const debit = await P.postRedemptionDebit(c, {
    userId: Number(owner),
    need: q.pointsRequired,
    orderId: Number(orderId),
    requestKey: V.digest({ namespace: 'points-sku-v2', owner, key: r.key }),
    now: q._now,
  });
  if (debit.status !== 'posted')
    V.fail('SKU_POINTS_DEBIT_INCONSISTENT', '點數與 request 結果不一致', 503);
  const before = n(products.get(i.skuId).stock),
    sv = String(products.get(i.skuId).stock_version),
    [stock] = await c.query(
      'UPDATE products SET stock=stock-?,stock_version=stock_version+1 WHERE id=? AND stock>=? AND stock_version=?',
      [i.quantity, i.skuId, i.quantity, sv],
    );
  if (stock.affectedRows !== 1)
    V.fail('SKU_POINTS_STOCK_CONFLICT', 'SKU 庫存不足或版本已變更', 409);
  await c.query(
    'INSERT INTO sku_inventory_movements(product_id,movement_type,delta,stock_before,stock_after,stock_version_after,order_item_id,event_key,request_hash,actor_user_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
    [
      i.skuId,
      'sale',
      -i.quantity,
      before,
      before - i.quantity,
      V.increment(sv),
      itemId,
      `sku-points:${orderId}:sale:${i.skuId}`,
      r.hash,
      owner,
      'Exact SKU points redemption',
    ],
  );
  await c.query(
    "INSERT INTO points_redemption_orders(order_id,user_id,product_id,quantity,points_each,points_spent,shipping_mode,shipping_fee,shipping_payment_status,debit_txn_id,product_name_snapshot,created_at,order_item_id) VALUES(?,?,?,?,?,?,'free',0,'not_required',?,?,?,?)",
    [
      orderId,
      owner,
      i.skuId,
      i.quantity,
      n(o.points_cost),
      q.pointsRequired,
      debit.txnId,
      p.name,
      P.sqlUtc(q._now),
      itemId,
    ],
  );
  await require('./in-app-notifications').enqueueNotification(
    c,
    {
      userId: Number(owner),
      kind: 'order_created',
      reference: orderId,
      eventKey: 'order:' + orderId + ':created',
    },
    settings.notificationEnv || {},
  );
  return finish(c, r, {
    orderId,
    skuId: i.skuId,
    familyId: p.family_id,
    offerVersion: i.expectedOfferVersion,
    pointsSpent: q.pointsRequired,
    debitTxnId: debit.txnId,
    shippingPaymentStatus: 'not_required',
    paymentStatus: '未付款',
  });
}
async function lookup(c, owner, key, admin = false) {
  owner = V.id(String(owner), 'actor');
  if (!admin) await Cart.actor(c, owner);
  const [[r]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=?',
    [(admin ? 'points-sku-offer-v2:' : 'points-sku-v2:') + owner, V.requestKey(key)],
  );
  return r?.result_json
    ? { status: 'committed', result: json(r.result_json), retryAllowed: false }
    : { status: r ? 'unresolved' : 'not_found', retryAllowed: false };
}
async function saveOffer(c, actor, id, body, key) {
  id = V.id(id, 'sku');
  actor = V.id(String(actor), 'actor');
  V.fields(body, [
    'expectedOfferVersion',
    'pointsCost',
    'perOrderLimit',
    'status',
    'shippingMode',
    'shippingFee',
    'freeShippingMinPoints',
    'startsAt',
    'endsAt',
    'memberLimitUnit',
    'perMemberLimit',
    'memberLimitScope',
  ]);
  const [[admin]] = await c.query(
    'SELECT id,role,status,is_deleted FROM users WHERE id=? FOR SHARE',
    [actor],
  );
  if (
    !admin ||
    admin.role !== 'admin' ||
    admin.status !== 'active' ||
    Number(admin.is_deleted) !== 0
  )
    V.fail('SKU_ADMIN_REQUIRED', 'Admin required', 403);
  const b = require('./points-rules').validateRedemptionItem(
    Object.fromEntries(
      Object.entries(body).filter(
        ([k]) =>
          ![
            'expectedOfferVersion',
            'memberLimitUnit',
            'perMemberLimit',
            'memberLimitScope',
          ].includes(k),
      ),
    ),
  );
  for (const time of [b.startsAt, b.endsAt])
    if (
      time !== null &&
      (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(time))
    )
      V.fail('SKU_OFFER_DATE_INVALID', '請使用帶時區的 ISO 時間');
  if (
    !['unlimited', 'requests', 'units'].includes(body.memberLimitUnit) ||
    body.memberLimitScope !== 'sku_lifetime' ||
    (body.memberLimitUnit === 'unlimited'
      ? body.perMemberLimit !== null
      : !Number.isSafeInteger(body.perMemberLimit) ||
        body.perMemberLimit < 1 ||
        body.perMemberLimit > 4294967295)
  )
    V.fail('SKU_MEMBER_LIMIT_POLICY_INVALID', '請明確設定限制單位、數值與 SKU lifetime 範圍');
  if (body.expectedOfferVersion !== null) version(body.expectedOfferVersion);
  const r = await request(c, 'points-sku-offer-v2:' + actor, key, { id, body });
  if (r.result) return { ...r.result, replayed: true };
  await Cash.lockCatalog(c, [id]);
  const p = await metadata(c, id, { admin: true }),
    old = await offer(c, id, true);
  if (
    old
      ? String(old.offer_version) !== body.expectedOfferVersion
      : body.expectedOfferVersion !== null
  )
    V.fail('SKU_OFFER_VERSION_CONFLICT', 'Offer 已被修改，請重新讀取', 409);
  const next = old ? V.increment(String(old.offer_version)) : '1';
  const args = [
    b.pointsCost,
    b.perOrderLimit,
    b.status,
    b.shippingMode === 'free_over_points' ? 'threshold_free' : b.shippingMode,
    b.shippingFee,
    b.freeShippingMinPoints,
    b.startsAt ? P.sqlUtc(b.startsAt) : null,
    b.endsAt ? P.sqlUtc(b.endsAt) : null,
    body.memberLimitUnit,
    body.perMemberLimit,
    body.memberLimitScope,
    next,
    actor,
  ];
  if (old) {
    const [updated] = await c.query(
      'UPDATE points_redemption_items SET points_cost=?,per_order_limit=?,status=?,shipping_mode=?,shipping_fee=?,free_shipping_min_points=?,starts_at=?,ends_at=?,member_limit_unit=?,per_member_limit=?,member_limit_scope=?,offer_version=?,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE product_id=? AND offer_version=?',
      [...args, id, old.offer_version],
    );
    if (updated.affectedRows !== 1)
      V.fail('SKU_OFFER_VERSION_CONFLICT', 'Offer version conflict', 409);
  } else
    await c.query(
      'INSERT INTO points_redemption_items(points_cost,per_order_limit,status,shipping_mode,shipping_fee,free_shipping_min_points,starts_at,ends_at,member_limit_unit,per_member_limit,member_limit_scope,offer_version,updated_by,product_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
      [...args, id],
    );
  await c.query(
    'INSERT INTO catalog_admin_audit(actor_user_id,action,family_id,product_id,request_key,before_version,after_version,before_hash,after_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
    [
      actor,
      'points_offer_update',
      p.family_id,
      id,
      r.key,
      old?.offer_version ?? null,
      next,
      V.digest(old),
      V.digest(body),
    ],
  );
  return finish(c, r, { skuId: id, offerId: id, offerVersion: next });
}
async function family(c, id) {
  id = V.id(id);
  const [rows] = await c.query(
    "SELECT id FROM products WHERE family_id=CAST(? AS UNSIGNED) AND catalog_visibility='points_only' ORDER BY sort_order,id LIMIT 101",
    [id],
  );
  if (rows.length > 100) V.fail('SKU_POINTS_CATALOG_INVALID', '規格數量需人工覆核', 503);
  const skus = [];
  for (const row of rows) {
    try {
      const p = await metadata(c, String(row.id));
      skus.push(dto(p, await offer(c, String(row.id))));
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  if (!skus.length) V.fail('SKU_POINTS_NOT_FOUND', '找不到公開兌換商品', 404);
  return { familyId: id, name: skus[0].name, skus, submissionEnabled: false };
}
async function publicAsset(c, id) {
  id = V.id(id);
  const [[asset]] = await c.query(
    `SELECT a.stored_path FROM product_media_assets a WHERE a.id=CAST(? AS UNSIGNED) AND a.status='attached' AND EXISTS(SELECT 1 FROM products p JOIN product_families f ON f.id=p.family_id AND f.category_id=p.category_id JOIN product_categories c ON c.id=f.category_id AND c.division_id=f.division_id JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=f.division_id JOIN business_divisions d ON d.id=f.division_id JOIN product_media_assets main ON main.id=f.main_asset_id AND main.status='attached' JOIN points_redemption_items o ON o.product_id=p.id WHERE f.product_kind='fixed_physical' AND f.status='active' AND p.status='active' AND p.catalog_visibility='points_only' AND p.fulfillment_type='physical' AND p.sku_version>0 AND o.offer_version>0 AND o.status='active' AND d.is_active=1 AND d.show_in_nav=1 AND d.code IN ('beauty','food','agriculture') AND c.is_active=1 AND g.is_active=1 AND (f.main_asset_id=a.id OR p.variant_asset_id=a.id))`,
    [id],
  );
  if (!asset) V.fail('SKU_ASSET_NOT_PUBLIC', '找不到公開圖片', 404);
  return asset.stored_path;
}
module.exports = {
  codec,
  metadata,
  offer,
  dto,
  list,
  input,
  preview,
  publicPreview,
  redeem,
  lookup,
  saveOffer,
  publicAsset,
  family,
};
