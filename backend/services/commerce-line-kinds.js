'use strict';
// Which commerce notifications are also pushed to LINE. Every notification still reaches the member's in-app list;
// the others are marked 不需寄送 for LINE. The free LINE plan has 200 messages a month, so by default only the
// notices that need the member to act or that they wait for are pushed.
// COMMERCE_LINE_KINDS: empty = this default; 'all' = every kind; otherwise a comma-separated list of kinds.
const DEFAULT_LINE_KINDS = Object.freeze(['order_created', 'payment_due_soon', 'payment_confirmed', 'shipment_dispatched', 'pickup_store_closed',
  'redemption_dispatched', 'redemption_store_closed', 'appointment_reminder']);

function lineKinds(env = {}) {
  const value = String(env.COMMERCE_LINE_KINDS ?? '').trim();
  if (!value) return new Set(DEFAULT_LINE_KINDS);
  if (value === 'all') return null;
  return new Set(value.split(',').map((s) => s.trim()).filter(Boolean));
}
/** True when this kind of notification is pushed to LINE. */
function pushesToLine(env, kind) { const kinds = lineKinds(env); return !kinds || kinds.has(kind); }

module.exports = { DEFAULT_LINE_KINDS, lineKinds, pushesToLine };
