'use strict';
// Extend the existing D2-D double. Uses the REAL FEFO/ledger primitive; serial Mock scheduler != InnoDB.
const Base = require('./sku-orders-memory.cjs');
function fixture() {
  const base = Base.fixture(),
    s = base.state;
  const now = new Date('2026-10-29T00:00:00Z');
  s.products.forEach((p) => (p.catalog_visibility = 'points_only'));
  s.users.forEach((u) => (u.email = 'synthetic@example.invalid'));
  Object.assign(s, {
    offers: s.products.map((p, i) => ({
      product_id: p.id,
      points_cost: i ? 80 : 40,
      per_order_limit: 2,
      status: 'active',
      shipping_mode: 'free',
      shipping_fee: null,
      free_shipping_min_points: null,
      starts_at: null,
      ends_at: null,
      offer_version: '1',
      member_limit_unit: 'unlimited',
      per_member_limit: null,
      member_limit_scope: 'sku_lifetime',
    })),
    addresses: [1000, 1001].map((id) => ({
      id: String(id),
      user_id: id,
      version: 1,
      address_version: '1',
      recipient_name: '合成收件人',
      phone: '0912345678',
      county: '臺北市',
      district: '中正區',
      postal_code: '100',
      address_detail: '合成路1號',
      address_data_version: require('../services/data/taiwan-postal-areas.json').version,
    })),
    lots: [1000, 1001].flatMap((id) => [
      { id: String(id * 10), userId: id, points: 40, expiresAt: '2026-11-01T00:00:00Z' },
      { id: String(id * 10 + 1), userId: id, points: 80, expiresAt: '2027-06-01T00:00:00Z' },
    ]),
    txns: [],
    allocations: [],
    accounts: { 1000: 120, 1001: 120 },
    sidecars: [],
    audits: [],
    debt: 0,
  });
  let fault = '',
    seq = 9000;
  const calls = [];
  async function query(sql, a = []) {
    calls.push({ sql, args: structuredClone(a) });
    if (sql.includes('@@SESSION.foreign_key_checks')) return [[{ fk_checks:1 }]];
    if (sql.includes('STATISTICS') && sql.includes("TABLE_NAME='order_items'")) return [[...['id','order_id','product_id'].map((COLUMN_NAME,i)=>({INDEX_NAME:'uq_sku_order_item_identity',COLUMN_NAME,SEQ_IN_INDEX:i+1,NON_UNIQUE:0,SUB_PART:null}))]];
    if (fault && sql.includes(fault))
      throw Object.assign(Error('Injected ' + fault), { code: 'MOCK_FAULT' });
    if (
      sql.includes('INFORMATION_SCHEMA.STATISTICS') &&
      sql.includes("TABLE_NAME='points_redemption_orders'")
    )
      return [
        ['user_id', 'product_id', 'quantity'].map((COLUMN_NAME, i) => ({
          INDEX_NAME: 'idx_sku_redemption_member_limit',
          COLUMN_NAME,
          SEQ_IN_INDEX: String(i + 1), NON_UNIQUE: 1, SUB_PART: null, IS_VISIBLE: 'YES',
        })),
      ];
    if (sql.startsWith('SELECT a.stored_path FROM product_media_assets')) {
      const asset = s.assets.find((x) => x.id === a[0] && x.status === 'attached'),
        ok = s.products.some(
          (p) =>
            p.catalog_visibility === 'points_only' &&
            p.status === 'active' &&
            s.families.some(
              (f) =>
                f.id === p.family_id &&
                f.product_kind === 'fixed_physical' &&
                f.status === 'active' &&
                (f.main_asset_id === a[0] || p.variant_asset_id === a[0]),
            ) &&
            s.offers.some(
              (o) => o.product_id === p.id && o.status === 'active' && o.offer_version !== '0',
            ),
        );
      return [asset && ok ? [asset] : []];
    }
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS') && sql.includes('TABLE_NAME=?'))
      return [
        Object.entries(
          a[0] === 'points_redemption_items'
            ? {
                offer_version: 'bigint unsigned',
                member_limit_unit: 'varchar(16)',
                per_member_limit: 'int unsigned',
                member_limit_scope: 'varchar(24)',
              }
            : { order_item_id: 'int' },
        ).map(([COLUMN_NAME, COLUMN_TYPE]) => ({ COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE: 'YES', COLUMN_DEFAULT: null, CHARACTER_SET_NAME:'ascii', COLLATION_NAME:'ascii_bin' })),
      ];
    if (sql.includes('INFORMATION_SCHEMA.CHECK_CONSTRAINTS')) return [[{ TABLE_NAME: 'points_redemption_items', CHECK_CLAUSE: require('../services/sku-points-contract').MEMBER_LIMIT_CHECK }]];
    if (sql.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS')) {
      const [r] = await base.query(sql, a);
      return [
        [
          ...r,
          {
            CONSTRAINT_NAME: 'chk_sku_offer_member_limit',
            CONSTRAINT_TYPE: 'CHECK',
            ENFORCED: 'YES',
          },
        ],
      ];
    }
    if (sql.includes('INFORMATION_SCHEMA.KEY_COLUMN_USAGE'))
      return [
        [
          ['order_item_id', 'id'],
          ['order_id', 'order_id'],
          ['product_id', 'product_id'],
        ].map(([COLUMN_NAME, REFERENCED_COLUMN_NAME], i) => ({
          COLUMN_NAME,
          REFERENCED_COLUMN_NAME,
          CONSTRAINT_NAME: 'fk_sku_redemption_item_identity', DELETE_RULE: 'RESTRICT', UPDATE_RULE: 'RESTRICT',
          REFERENCED_TABLE_NAME: 'order_items',
          ORDINAL_POSITION: i + 1,
        })),
      ];
    if (sql.startsWith('SELECT p.id AS sku_id') && sql.includes('main.status AS main_status')) {
      const p = s.products.find((p) => String(p.id) === a[0]),
        f = s.families.find((f) => f.id === p?.family_id),
        cat = s.categories.find((c) => c.id === f?.category_id),
        g = s.groups.find((g) => g.id === cat?.group_id),
        d = s.divisions.find((d) => d.id === f?.division_id),
        asset = s.assets.find((x) => x.id === f?.main_asset_id);
      return [
        p && f && cat && g && d
          ? [
              {
                ...structuredClone(p),
                sku_id: p.id,
                name: f.name,
                family_status: f.status,
                family_version: f.version,
                product_kind: f.product_kind,
                fulfillment_profile: f.fulfillment_profile,
                category_id: cat.id,
                category_name: cat.name,
                group_id: g.id,
                group_name: g.name,
                division: d.code,
                division_active: d.is_active,
                category_active: cat.is_active,
                group_active: g.is_active,
                show_in_nav: d.show_in_nav,
                asset_id: asset?.id,
                main_status: asset?.status,
                sku_status: p.status,
              },
            ]
          : [],
      ];
    }
    if (sql.startsWith('SELECT DISTINCT CAST(f.id'))
      return [
        s.families
          .filter((f) => !a[0] || BigInt(f.id) < BigInt(a[0]))
          .map((f) => ({ family_id: f.id })),
      ];
    if (sql.startsWith('SELECT id FROM products WHERE family_id'))
      return [s.products.filter((p) => p.family_id === a[0])];
    if (sql.startsWith('SELECT *,CAST(offer_version'))
      return [structuredClone(s.offers.filter((o) => String(o.product_id) === a[0]))];
    if (sql.startsWith('SELECT *,CAST(version AS CHAR) AS address_version'))
      return [
        s.addresses
          .filter((x) => String(x.user_id) === a[0] && x.id === a[1])
          .map((x) => ({ ...x, address_version: String(x.version) })),
      ];
    if (sql.startsWith('SELECT email FROM users'))
      return [s.users.filter((u) => String(u.id) === a[0])];
    if (sql.startsWith('SELECT CAST(COUNT(*) AS CHAR) AS requests')) {
      const r = s.sidecars.filter((r) => r.user_id === a[0] && r.product_id === a[1]);
      return [
        [{ requests: String(r.length), units: String(r.reduce((n, x) => n + x.quantity, 0)) }],
      ];
    }
    if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
    if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: a[0] }]];
    if (sql.includes('FROM points_lots l') && sql.includes('AS lotPoints'))
      return [
        s.lots
          .filter((l) => l.userId === a[0])
          .map((l) => ({
            lotId: l.id,
            sourceType: 'admin_grant',
            lotPoints: l.points,
            allocated: s.allocations
              .filter((x) => x.lotId === l.id)
              .reduce((n, x) => n + x.points, 0),
            maturesAt: '2026-01-01T00:00:00Z',
            effectiveAt: '2026-01-01T00:00:00Z',
            expiresAt: l.expiresAt,
            voidedAt: null,
          }))
          .filter(
            (l) =>
              l.lotPoints > l.allocated &&
              (!sql.includes('l.expires_at>?') ||
                Date.parse(l.expiresAt) > Date.parse(a[2].replace(' ', 'T') + 'Z')),
          )
          .sort(
            (a, b) =>
              Date.parse(a.expiresAt) - Date.parse(b.expiresAt) ||
              Number(a.lotId) - Number(b.lotId),
          ),
      ];
    if (sql.startsWith('SELECT CAST(COALESCE(SUM(pending_delta)'))
      return [
        [
          {
            pending: '0',
            available: String(
              s.lots.filter((x) => x.userId === a[0]).reduce((n, x) => n + x.points, 0) +
                s.txns.filter((t) => t.userId === a[0]).reduce((n, t) => n + t.ad, 0),
            ),
            debt: String(s.debt),
          },
        ],
      ];
    if (sql.startsWith('SELECT type,CAST'))
      return [
        s.txns
          .filter((t) => t.userId === a[0])
          .map((t) => ({ type: 'redeem', total: String(-t.ad) })),
      ];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash'))
      return [s.txns.filter((t) => t.key === a[0]).map((t) => ({ id: t.id, requestHash: t.hash }))];
    if (sql.startsWith('INSERT INTO points_transactions')) {
      s.txns.push({
        id: String(++seq),
        userId: a[0],
        ad: a[3],
        orderId: a[5],
        key: a[6],
        hash: a[7],
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO points_allocations')) {
      s.allocations.push({ txnId: a[0], lotId: a[1], points: a[2] });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE points_accounts SET available_points')) {
      s.accounts[a[1]] -= a[0];
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO orders'))
      return base.query(sql, [...a.slice(0, 5), 0, 'points', '已成立']);
    if (sql.startsWith('INSERT INTO order_items'))
      return base.query(sql, [...a.slice(0, 3), 0, null, ...a.slice(3)]);
    if (sql.startsWith('INSERT INTO points_redemption_orders')) {
      if (
        !s.items.some(
          (x) =>
            String(x.id) === a[9] && String(x.order_id) === a[0] && String(x.product_id) === a[2],
        )
      )
        throw Error('Mock composite sidecar FK');
      s.sidecars.push({
        order_id: a[0],
        user_id: a[1],
        product_id: a[2],
        quantity: a[3],
        points_each: a[4],
        points_spent: a[5],
        debit_txn_id: a[6],
        product_name_snapshot: a[7],
        order_item_id: a[9],
      });
      return [{ affectedRows: 1 }];
    }
    if (
      sql.startsWith('UPDATE points_redemption_items') ||
      sql.startsWith('INSERT INTO points_redemption_items')
    ) {
      let o = s.offers.find((o) => String(o.product_id) === a[13]);
      if (sql.startsWith('UPDATE') && (!o || o.offer_version !== a[14]))
        return [{ affectedRows: 0 }];
      if (!o) {
        o = { product_id: Number(a[13]) };
        s.offers.push(o);
      }
      Object.assign(
        o,
        Object.fromEntries(
          [
            'points_cost',
            'per_order_limit',
            'status',
            'shipping_mode',
            'shipping_fee',
            'free_shipping_min_points',
            'starts_at',
            'ends_at',
            'member_limit_unit',
            'per_member_limit',
            'member_limit_scope',
            'offer_version',
            'updated_by',
          ].map((k, i) => [k, a[i]]),
        ),
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO catalog_admin_audit')) {
      s.audits.push(a);
      return [{ affectedRows: 1 }];
    }
    return base.query(sql, a);
  }
  const pool = {
    async getConnection() {
      const c = await base.pool.getConnection();
      return { ...c, query };
    },
  };
  return {
    ...base,
    query,
    pool,
    calls,
    state: s,
    now,
    fail: (x) => {
      fault = x;
    },
  };
}
module.exports = { fixture };
