'use strict';
// SELECT-only SQL contract double. Does NOT execute MySQL or prove an optimizer/locking plan.
const S = require('../services/sku-schema-contract');
function fixture() {
  const d = {
      id: '1',
      code: 'beauty',
      name: '美妝・保養・美容',
      is_active: 1,
      show_in_nav: 1,
      version: '1',
    },
    g = { id: '1', division_id: '1', name: '保養系列', is_active: 1 },
    cat = { id: '1', division_id: '1', group_id: '1', name: '精華保養', is_active: 1 };
  const f = {
    id: '9007199254743001',
    division_id: '1',
    category_id: '1',
    name: '合成精華',
    description: 'Synthetic only',
    slug: 'synthetic-serum',
    status: 'active',
    product_kind: 'fixed_physical',
    main_asset_id: '101',
    version: '1',
  };
  const p = {
    id: 901,
    family_id: f.id,
    category_id: '1',
    price: '1200',
    member_price: '1080.00',
    stock: 8,
    status: 'active',
    catalog_visibility: 'public',
    fulfillment_type: 'physical',
    sku_version: '1',
    stock_version: '0',
    variant_label: '30ml',
    product_code: 'SYN-30',
    options_json: { schemaVersion: 1, capacity: { value: '30', unit: 'ml' } },
    variant_asset_id: null,
    sort_order: 0,
  };
  const state = {
    divisions: [d],
    groups: [g],
    categories: [cat],
    families: [f],
    products: [
      p,
      {
        ...structuredClone(p),
        id: 902,
        price: '4800',
        member_price: '4320.00',
        stock: 3,
        variant_label: '200ml',
        product_code: 'SYN-200',
        sort_order: 1,
      },
    ],
    assets: [
      { id: '101', status: 'attached', stored_path: 'products/public.png' },
      { id: '102', status: 'staged', stored_path: 'products/private.png' },
    ],
    media: [],
    // 行銷活動 (schema 054): none unless a test adds some.
    promotions: [],
    // 前台展示 (schema 056): tags { id, name, tone, is_active }, tagItems { tag_id, family_id }, displayTags { family_id, tag_id }.
    tags: [],
    tagItems: [],
    displayTags: [],
    // 置頂商品 (schema 060): family ids in order; null = the table does not exist yet.
    pins: null,
    missingSchema: false,
  };
  const calls = [];
  let connections = 0;
  const idSort = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  function joined() {
    return state.products.flatMap((p) => {
      const f = state.families.find((f) => f.id === p.family_id),
        d = state.divisions.find((d) => d.id === f?.division_id),
        c = state.categories.find(
          (c) => c.id === f?.category_id && c.division_id === f?.division_id,
        ),
        g = state.groups.find((g) => g.id === c?.group_id && g.division_id === f?.division_id),
        main = state.assets.find((a) => a.id === f?.main_asset_id && a.status === 'attached');
      return f?.status === 'active' &&
        f.product_kind === 'fixed_physical' &&
        d?.is_active &&
        d.show_in_nav &&
        ['beauty', 'food', 'agriculture'].includes(d.code) &&
        c?.is_active &&
        g?.is_active &&
        main &&
        p.category_id === f.category_id &&
        p.status === 'active' &&
        p.catalog_visibility === 'public' &&
        p.fulfillment_type === 'physical' &&
        Number(p.sku_version) > 0
        ? [{ f, p, d, c, g }]
        : [];
    });
  }
  function selected(sql, args) {
    let rows = joined(),
      at = 0;
    for (const [pattern, key, prop] of [
      [' AND d.code=?', 'd', 'code'],
      [' AND g.id=?', 'g', 'id'],
      [' AND c.id=?', 'c', 'id'],
    ])
      if (sql.includes(pattern)) {
        const value = args[at++];
        rows = rows.filter((r) => r[key][prop] === value);
      }
    if (sql.includes('f.name LIKE ? ESCAPE')) {
      const q = args[at++]
        .slice(1, -1)
        .replace(/!([!%_])/g, '$1')
        .toLowerCase();
      // A product number matches only in full (and only ASCII text is compared with it).
      const code = sql.includes('product_code=?') ? String(args[at++]).toLowerCase() : null;
      rows = rows.filter(
        (r) =>
          r.f.name.toLowerCase().includes(q) ||
          (code !== null && rows.some((x) => x.f.id === r.f.id && x.p.product_code.toLowerCase() === code)),
      );
    }
    if (sql.includes('FROM product_tag_items ti JOIN product_tags tt')) {
      const tag = String(args[at++]);
      rows = rows.filter((r) => state.tagItems.some((i) => i.tag_id === tag && String(i.family_id) === String(r.f.id)) && state.tags.some((t) => t.id === tag && t.is_active));
    }
    if (sql.includes(' AND f.id=? GROUP BY')) {
      const familyId = args[at++];
      rows = rows.filter((r) => r.f.id === familyId);
    }
    return { rows, at };
  }
  function aggregates(rows) {
    return [...new Set(rows.map((r) => r.f.id))].map((id) => {
      const all = rows.filter((r) => r.f.id === id).map((r) => r.p),
        sale = all.filter((p) => p.stock > 0),
        min = (col) => (sale.length ? String(Math.min(...sale.map(col))) : null),
        max = (col) => (sale.length ? String(Math.max(...sale.map(col))) : null);
      return {
        family_id: id,
        variant_count: String(all.length),
        available_count: String(sale.length),
        invalid_count: String(
          all.filter(
            (p) =>
              p.price == null ||
              Number(p.price) < 0 ||
              !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(p.price)) ||
              p.stock == null ||
              p.stock < 0 ||
              (p.member_price != null &&
                (Number(p.member_price) < 0 ||
                  Number(p.member_price) > Number(p.price) ||
                  !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(p.member_price)))),
          ).length,
        ),
        regular_min: min((p) => Number(p.price)),
        regular_max: max((p) => Number(p.price)),
        member_min: min((p) => Number(p.member_price ?? p.price)),
        member_max: max((p) => Number(p.member_price ?? p.price)),
      };
    });
  }
  const query = async (sql, args = []) => {
    calls.push({ sql, args: structuredClone(args) });
    // Emulate integer parameter casts, retaining the original SQL in evidence.
    sql = sql.replace(/CAST\(\? AS UNSIGNED\)/g, '?');
    if (/^(UPDATE|INSERT|DELETE|ALTER|CREATE|DROP)\b/i.test(sql))
      throw Error('D2-B write forbidden');
    if (sql.startsWith('SET TRANSACTION')) return [{}];
    if (sql.includes('FROM product_family_pins')) {
      if (state.pins === null) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [state.pins.map((id) => ({ family_id: String(id) }))];
    }
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS'))
      return [
        state.missingSchema
          ? []
          : Object.entries(S.columns).flatMap(([table, cols]) =>
              Object.entries(cols).map(([column, type]) => ({
                TABLE_NAME: table,
                COLUMN_NAME: column,
                COLUMN_TYPE: type,
              })),
            ),
      ];
    if (sql.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS'))
      return [
        S.constraints.map((name) => ({
          CONSTRAINT_NAME: name,
          CONSTRAINT_TYPE: name.startsWith('chk') ? 'CHECK' : 'FOREIGN KEY',
          ENFORCED: 'YES',
        })),
      ];
    if (sql.includes('INFORMATION_SCHEMA.STATISTICS'))
      return [
        Object.entries(S.indexes).flatMap(([name, [table, cols]]) =>
          cols.split(',').map((column, i) => ({
            TABLE_NAME: table,
            INDEX_NAME: name,
            COLUMN_NAME: column,
            SEQ_IN_INDEX: String(i + 1),
            NON_UNIQUE: '0',
          })),
        ),
      ];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS id FROM business_divisions'))
      return [state.divisions.filter((d) => d.code === args[0] && d.is_active && d.show_in_nav)];
    if (sql.startsWith('SELECT CAST(g.id AS CHAR) AS id FROM'))
      return [
        state.groups.filter(
          (g) =>
            g.id === args[0] &&
            g.is_active &&
            state.divisions.some(
              (d) =>
                d.id === g.division_id &&
                d.is_active &&
                d.show_in_nav &&
                (!args[1] || d.code === args[1]),
            ),
        ),
      ];
    if (sql.startsWith('SELECT CAST(c.id AS CHAR) AS id FROM'))
      return [
        state.categories.filter(
          (c) =>
            c.id === args[0] &&
            c.is_active &&
            state.groups.some((g) => g.id === c.group_id && g.is_active) &&
            (!args[1] || state.divisions.some((d) => d.id === c.division_id && d.code === args[1])),
        ),
      ];
    if (sql.startsWith('SELECT CAST(COUNT(*) AS CHAR) AS total')) {
      const all = aggregates(selected(sql, args).rows);
      return [
        [
          {
            total: String(all.length),
            invalid_count: String(all.reduce((n, r) => n + Number(r.invalid_count), 0)),
          },
        ],
      ];
    }
    if (sql.startsWith('SELECT CAST(a.family_id AS CHAR)')) {
      const { rows, at } = selected(sql, args);
      let all = aggregates(rows);
      const priceSort = sql.includes('a.regular_min IS NULL ASC'),
        descending = sql.includes('a.regular_min DESC');
      all.sort((a, b) =>
        priceSort
          ? a.regular_min === null || b.regular_min === null
            ? a.regular_min === b.regular_min
              ? idSort(a.family_id, b.family_id)
              : a.regular_min === null
                ? 1
                : -1
            : (Number(a.regular_min) - Number(b.regular_min)) * (descending ? -1 : 1) ||
              idSort(a.family_id, b.family_id)
          : -idSort(a.family_id, b.family_id),
      );
      if (sql.includes(' WHERE a.family_id IN (?)')) all = all.filter((r) => args[at].includes(String(r.family_id)));
      else if (sql.includes(' WHERE a.family_id NOT IN (?)')) all = all.filter((r) => !args[at].includes(String(r.family_id)));
      else if (sql.includes(' WHERE a.family_id<'))
        all = all.filter((r) => idSort(r.family_id, args[at]) < 0);
      else if (sql.includes(' WHERE a.regular_min IS NULL AND'))
        all = all.filter((r) => r.regular_min === null && idSort(r.family_id, args[at]) > 0);
      else if (sql.includes(' WHERE (a.regular_min')) {
        const price = Number(args[at]),
          id = args[at + 2];
        all = all.filter(
          (r) =>
            r.regular_min === null ||
            (descending ? Number(r.regular_min) < price : Number(r.regular_min) > price) ||
            (Number(r.regular_min) === price && idSort(r.family_id, id) > 0),
        );
      }
      if (sql.includes(' OFFSET ')) return [all.slice(args.at(-1), args.at(-1) + args.at(-2))];
      return [sql.includes(' LIMIT ') ? all.slice(0, args.at(-1)) : all];
    }
    if (sql.startsWith('SELECT f.id AS family_id,COUNT(*)'))
      return [aggregates(selected(sql, args).rows)];
    if (sql.startsWith('SELECT CAST(f.id AS CHAR) AS family_id'))
      return [
        state.families
          .filter((f) => args.includes(f.id))
          .map((f) => {
            const r = joined().find((r) => r.f.id === f.id);
            return {
              ...f,
              family_id: f.id,
              group_id: r.g.id,
              group_name: r.g.name,
              category_id: r.c.id,
              category_name: r.c.name,
              division: r.d.code,
              division_id: r.d.id,
            };
          }),
      ];
    if (sql.startsWith('SELECT p.id,CAST(p.family_id'))
      return [
        joined()
          .filter((r) => args.includes(r.f.id))
          .map(({ p, f }) => ({
            ...structuredClone(p),
            public_asset_id: state.assets.some(
              (a) => a.id === p.variant_asset_id && a.status === 'attached',
            )
              ? p.variant_asset_id
              : f.main_asset_id,
          }))
          .sort(
            (a, b) =>
              idSort(a.family_id, b.family_id) || a.sort_order - b.sort_order || a.id - b.id,
          ),
      ];
    if (sql.startsWith('SELECT CAST(m.family_id AS CHAR) AS family_id'))
      return [
        state.media
          .filter((m) => args.includes(m.family_id) && state.assets.some((a) => a.id === m.asset_id && a.status === 'attached'))
          .sort((a, b) => idSort(a.family_id, b.family_id) || a.sort_order - b.sort_order || idSort(a.asset_id, b.asset_id))
          .map((m) => ({ family_id: m.family_id, asset_id: m.asset_id })),
      ];
    if (sql.startsWith('SELECT CAST(family_id AS CHAR)'))
      return [
        state.products
          .filter(
            (p) =>
              String(p.id) === args[0] &&
              p.status === 'active' &&
              p.catalog_visibility === 'public' &&
              p.fulfillment_type === 'physical',
          )
          .map((p) => ({ family_id: p.family_id })),
      ];
    if (sql.startsWith('SELECT a.stored_path'))
      return [
        state.assets.filter(
          (a) =>
            a.id === args[0] &&
            a.status === 'attached' &&
            joined().some(
              (r) =>
                r.f.main_asset_id === a.id ||
                r.p.variant_asset_id === a.id ||
                state.media.some((m) => m.family_id === r.f.id && m.asset_id === a.id),
            ),
        ),
      ];
    if (sql.includes('FROM business_divisions WHERE is_active'))
      return [
        state.divisions.filter(
          (d) => d.is_active && d.show_in_nav && ['beauty', 'food', 'agriculture'].includes(d.code),
        ),
      ];
    if (sql.includes('g.name FROM product_category_groups'))
      return [state.groups.filter((g) => g.is_active)];
    if (sql.includes('c.name FROM product_categories'))
      return [state.categories.filter((c) => c.is_active)];
    // points-hold-compatibility: active mall reservations block legacy point writers.
    if (sql.startsWith('SELECT order_id FROM points_mall_point_holds WHERE user_id=?')) return [(state.mallHolds || []).filter(h => String(h.userId) === String(args[0])).map(h => ({ order_id: h.orderId }))];
    if (sql.includes('FROM product_tag_items i JOIN product_tags t')) {
      return [state.tagItems.filter((i) => args[0].includes(String(i.family_id))).flatMap((i) => {
        const t = state.tags.find((x) => x.id === i.tag_id && x.is_active);
        return t ? [{ family_id: String(i.family_id), id: t.id, name: t.name, tone: t.tone, shape: t.shape || 'ribbon', shown: state.displayTags.some((d) => String(d.family_id) === String(i.family_id) && d.tag_id === t.id) ? 1 : 0 }] : [];
      })];
    }
    if (sql.includes('FROM promotions') && sql.includes("kind='bonus_points'")) {
      const at = args[0];
      return [state.promotions.filter((p) => p.is_enabled && p.kind === 'bonus_points' && p.starts_at <= at && p.ends_at > at)
        .map((p) => ({ id: p.id, name: p.name, min_amount: p.min_amount ?? 0, bonus_points: p.bonus_points ?? null, points_multiplier: p.points_multiplier ?? null }))];
    }
    if (sql.includes('FROM promotions') && sql.includes("kind='threshold'")) {
      const at = args[0];
      return [state.promotions.filter((p) => p.is_enabled && p.kind === 'threshold' && p.starts_at <= at && p.ends_at > at)
        .map((p) => ({ id: p.id, name: p.name, audience: p.audience, min_amount: p.min_amount, discount_amount: p.discount_amount ?? null, free_shipping: p.free_shipping ? 1 : 0 }))];
    }
    // 優惠組合 (058): mix_match / bundle rows, their targets and bundle items.
    if (sql.includes('FROM promotions') && sql.includes("kind IN ('mix_match','bundle')")) {
      const at = args[0];
      return [state.promotions.filter((p) => p.is_enabled && ['mix_match', 'bundle'].includes(p.kind) && p.starts_at <= at && p.ends_at > at)
        .map((p) => ({ id: p.id, name: p.name, kind: p.kind, scope: p.scope || 'all', audience: p.audience || 'all', min_quantity: p.min_quantity ?? null, percent_off_bps: p.percent_off_bps ?? null,
          discount_amount: p.discount_amount ?? null, set_price: p.set_price ?? null, badge_text: null, ends_at: new Date(p.ends_at.replace(' ', 'T') + 'Z').toISOString() }))];
    }
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,CAST(category_id AS CHAR) AS category_id,CAST(division_id AS CHAR) AS division_id FROM product_families WHERE id IN'))
      return [state.families.filter((f) => args[0].includes(String(f.id))).map((f) => ({ id: String(f.id), category_id: String(f.category_id), division_id: String(f.division_id) }))];
    if (sql.includes('FROM promotion_bundle_items WHERE promotion_id IN'))
      return [state.promotions.filter((p) => args[0].includes(p.id)).flatMap((p) => (p.items || []).map((x) => ({ promotion_id: p.id, sku_id: String(x.sku_id), quantity: x.quantity })))];
    if (sql.includes('FROM promotions') && sql.includes('WHERE is_enabled=1')) {
      const at = args[0];
      return [state.promotions.filter((p) => p.is_enabled && ['percent_off', 'sale_price'].includes(p.kind) && p.starts_at <= at && p.ends_at > at)
        .map((p) => ({ id: p.id, name: p.name, kind: p.kind, scope: p.scope, audience: p.audience, percent_off_bps: p.percent_off_bps ?? null, badge_text: p.badge_text ?? null, ends_at: new Date(p.ends_at.replace(' ', 'T') + 'Z').toISOString() }))];
    }
    if (sql.includes('FROM promotion_targets WHERE promotion_id IN'))
      return [state.promotions.filter((p) => args[0].includes(p.id)).flatMap((p) => (p.targets || []).map((t) => ({ promotion_id: p.id, target_type: t.type, target_id: t.id })))];
    if (sql.includes('FROM promotion_sku_prices WHERE promotion_id IN'))
      return [state.promotions.filter((p) => args[0].includes(p.id)).flatMap((p) => (p.prices || []).map((x) => ({ promotion_id: p.id, sku_id: x.sku_id, price: x.price })))];
    // 優惠券 (063): no coupon is set up in these fixtures, so the worker gives none.
    if (sql === 'SELECT scope FROM coupons LIMIT 0') return [[]]; // 087 適用對象
    if (sql.includes("FROM coupons c WHERE c.kind='member' AND c.auto_issue=?")) return [[]];
    // 推薦好友獎勵點數 (094): none set in these fixtures.
    if (sql.includes('FROM point_campaigns p WHERE p.auto_issue=?')) return [[]]; // 點數活動 (094): no referral campaign running
    if (sql.includes('FROM member_coupons m JOIN coupons c ON c.id=m.coupon_id')) return [[]];
    // 到貨通知 (072): nobody waits for a restock in these fixtures.
    if (sql.includes('FROM restock_requests r JOIN products p')) return [[]];
    // 購物車遺留提醒 (074): no carts waiting in these fixtures.
    if (sql.includes('FROM cart_item ci JOIN users u')) return [[]];
    if (sql.startsWith('SELECT user_id AS userId, cart_signature')) return [[]];
    // 會員等級 (084): every member is 白鑽 unless a test sets state.userTiers; no thresholds unless state.tierSettings.
    if (sql === 'SELECT role,tier FROM users WHERE id=?') return [[{ role: 'member', tier: (state.userTiers || {})[String(args[0])] || 'white' }]];
    if (sql.startsWith('SELECT tier,min_spend,free_shipping_min')) return [state.tierSettings || []];
    throw Error('Unmocked public SQL: ' + sql);
  };
  return {
    state,
    calls,
    query,
    get connections() {
      return connections;
    },
    pool: {
      async getConnection() {
        connections++;
        return {
          query,
          beginTransaction: async () => {},
          commit: async () => {},
          rollback: async () => {},
          release() {},
        };
      },
    },
  };
}
module.exports = { fixture };
