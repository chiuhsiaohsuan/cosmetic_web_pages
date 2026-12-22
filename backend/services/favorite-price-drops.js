'use strict';
// 收藏降價通知 (schema 077). The commerce worker looks at the products members keep in 我的收藏 and compares the lowest
// price a member can buy each at now (會員價, or a running 打折 / 特價; options in stock only) with the price it saw last
// time (member_favorites.price_seen_cents):
//   - first look: remember the price, say nothing;
//   - lower: remember it, and tell the member in-app unless they were told about this product in the last 7 days;
//   - higher (an offer ended): remember it, so the next drop is told again.
// Products not on sale, sold out or not public are skipped and keep their remembered price.
const R = require('./promotion-rules');
const QUIET_DAYS = 7;
const FAMILIES_PER_RUN = 200;

const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || (e.code === 'ER_BAD_FIELD_ERROR' && /price_seen_cents|price_notified_at/.test(e.message || '')));
const T = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
const dollars = (cents) => (cents / 100n).toLocaleString('en-US');

/** The lowest member price of a public family's options in stock, in cents (null when none can be bought). */
function memberLowest(family) {
  let best = null;
  for (const s of family.skus || []) {
    if (s.availability !== 'available') continue;
    const offer = s.promotion?.members;
    const unit = R.lowestUnit({
      regularCents: R.cents(s.regularPrice),
      memberCents: s.memberPrice == null ? null : R.cents(s.memberPrice),
      isMember: true,
      promotions: offer ? [{ promotionId: offer.promotionId, membersOnly: offer.membersOnly, cents: R.cents(offer.price) }] : [],
    }).cents;
    if (best === null || unit < best) best = unit;
  }
  return best;
}

/** Worker pass. Returns how many members were told. `catalog` is injectable for tests. */
async function run(c, { now = new Date(), catalog = require('./sku-public-catalog'), limit = FAMILIES_PER_RUN } = {}) {
  let families;
  try {
    [families] = await c.query(
      'SELECT CAST(family_id AS CHAR) AS familyId FROM member_favorites GROUP BY family_id ORDER BY family_id LIMIT ?', [limit]);
  } catch (e) { if (missing(e)) return 0; throw e; }
  const N = require('./commerce-notifications');
  const quietBefore = new Date(now.getTime() - QUIET_DAYS * 86400000);
  let told = 0;
  for (const { familyId } of families) {
    let family;
    try { family = await catalog.family(c, familyId); } catch (e) { if (e.status === 404 || e.code === 'SKU_FAMILY_NOT_PUBLIC') continue; throw e; }
    const cents = memberLowest(family);
    if (cents === null) continue;
    const [rows] = await c.query(
      `SELECT f.user_id AS userId, f.price_seen_cents AS seen, (f.price_notified_at > ?) AS quiet FROM member_favorites f JOIN users u ON u.id=f.user_id
       WHERE f.family_id=? AND u.status='active' AND u.is_deleted=0 FOR UPDATE`, [T(quietBefore), familyId]);
    for (const r of rows) {
      const seen = r.seen == null ? null : BigInt(r.seen);
      if (seen === cents) continue;
      const drop = seen !== null && cents < seen;
      const quiet = Number(r.quiet) === 1;
      if (drop && !quiet) {
        await N.enqueue(c, { userId: r.userId, kind: 'price_drop', eventKey: `pricedrop:${r.userId}:${familyId}:${cents}:${now.getTime()}`,
          details: { familyId, productName: family.name, price: dollars(cents) } });
        await c.query('UPDATE member_favorites SET price_seen_cents=?, price_notified_at=? WHERE user_id=? AND family_id=?', [String(cents), T(now), r.userId, familyId]);
        told += 1;
      } else {
        await c.query('UPDATE member_favorites SET price_seen_cents=? WHERE user_id=? AND family_id=?', [String(cents), r.userId, familyId]);
      }
    }
  }
  return told;
}

module.exports = { run, memberLowest, QUIET_DAYS };
