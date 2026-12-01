'use strict';
// Synthetic serial scheduler, NOT an InnoDB/SQL adapter or durability simulation.
const P = require('../services/points-mall-policy');
function fixture() {
  let state = {
    members: { '9': { active: true, authVersion: 1, admin: false, debtPoints: 0 },
      '10': { active: true, authVersion: 1, admin: false, debtPoints: 0 },
      '1': { active: true, authVersion: 1, admin: true, debtPoints: 0 } },
    offers: { '12': { active: true, kind: 'fixed_physical', policyVersion: P.VERSION, temperature: 'ambient',
      deliveryCodes: P.DELIVERY.map(d => d.code), stock: 10, perOrderLimit: 5,
      startsAt: null, endsAt: null, memberLimitUnit: 'unlimited', memberLimitScope: 'sku_lifetime',
      pointsEach: 100, offerVersion: '2', familyVersion: '3', skuVersion: '4', specDigest: 'a'.repeat(64) } },
    lots: [ { lotId: '21', ownerId: '9', points: 150, allocated: 0, expiresAt: '2026-11-14T00:00:00.000Z',
      voidedAt: null, sourceReversed: false },
    { lotId: '22', ownerId: '9', points: 500, allocated: 0, expiresAt: '2027-01-01T00:00:00.000Z',
      voidedAt: null, sourceReversed: false } ],
    addresses: {}, orders: {}, requests: {}, receipts: {}, shipments: {}, cancellations: {},
    ledger: [], audits: [], nextOrder: 1, nextTxn: 1,
  };
  const control = { fault: null, commit: null, rollbackFail: false, releases: 0 };
  let tail = Promise.resolve();
  async function acquire() {
    const previous = tail; let unlock;
    tail = new Promise(resolve => { unlock = resolve; }); await previous; return unlock;
  }
  function repository(s) {
    function order(id) { if (!s.orders[id]) throw Error('missing synthetic order'); return s.orders[id]; }
    const methods = {
      member: async id => s.members[id], offer: async id => s.offers[id],
      address: async (owner, id) => s.addresses[owner + ':' + id],
      usage: async (owner, sku) => {
        const orders = Object.values(s.orders).filter(o => o.ownerId === owner && o.envelope.skuId === sku);
        return { requests: orders.length, units: orders.reduce((n, o) => n + o.envelope.quantity, 0) };
      },
      availablePoints: async (owner, at) => s.lots.filter(l => l.ownerId === owner && !l.voidedAt && l.expiresAt > at)
        .reduce((n, l) => n + l.points - l.allocated, 0),
      request: async (scope, key, hash) => {
        const name = scope + ':' + key, prior = s.requests[name];
        if (!prior) s.requests[name] = { hash, result: null };
        return prior;
      },
      findRequest: async (scope, key) => s.requests[scope + ':' + key],
      shipment: async id => s.shipments[id] || null,
      finish: async (scope, key, hash, result) => {
        const request = s.requests[scope + ':' + key];
        if (!request || request.hash !== hash || request.result) throw Error('invalid request completion');
        request.result = structuredClone(result);
      },
      createOrder: async record => {
        const id = String(s.nextOrder++);
        s.orders[id] = { ...structuredClone(record), orderId: id }; return id;
      },
      debitPoints: async ({ ownerId, points, orderId, at }) => {
        const allocations = [], txnId = String(s.nextTxn++); let left = points;
        for (const lot of s.lots.filter(l => l.ownerId === ownerId && !l.voidedAt && l.expiresAt > at)
          .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || Number(BigInt(a.lotId) - BigInt(b.lotId)))) {
          const n = Math.min(left, lot.points - lot.allocated);
          if (n) { lot.allocated += n; allocations.push({ lotId: lot.lotId, points: n }); left -= n; }
          if (!left) break;
        }
        if (left) throw Error('synthetic insufficient points');
        order(orderId).allocations = allocations;
        s.ledger.push({ txnId, orderId, type: 'redeem', availableDelta: -points, allocations });
        return { txnId, points };
      },
      takeStock: async (sku, quantity) => {
        if (s.offers[sku].stock < quantity) return false;
        s.offers[sku].stock -= quantity; return true;
      },
      attachDebit: async (id, txnId) => { order(id).debitTxnId = txnId; },
      order: async id => s.orders[id],
      receipt: async id => s.receipts[id],
      cancellation: async id => s.cancellations[id],
      insertReceipt: async (id, receipt) => {
        if (s.receipts[id]) throw Error('duplicate synthetic receipt'); s.receipts[id] = structuredClone(receipt);
      },
      insertShipment: async (id, shipment) => {
        if (s.shipments[id]) throw Error('duplicate synthetic shipment'); s.shipments[id] = structuredClone(shipment);
      },
      cancellationInputs: async id => ({ allocations: structuredClone(order(id).allocations),
        lots: s.lots.filter(l => order(id).allocations.some(a => a.lotId === l.lotId)),
        debtPoints: s.members[order(id).ownerId].debtPoints }),
      restorePoints: async (o, plan) => {
        for (const entry of plan.entries) {
          const lot = s.lots.find(l => l.lotId === entry.lotId);
          lot.allocated += entry.releaseAllocation;
          s.ledger.push({ txnId: String(s.nextTxn++), orderId: o.orderId, type: 'reversal',
            availableDelta: entry.reversalAvailableDelta, lotId: lot.lotId, allocation: entry.releaseAllocation });
          if (entry.expiredPoints) {
            lot.allocated += entry.expireAllocation;
            s.ledger.push({ txnId: String(s.nextTxn++), orderId: o.orderId, type: 'expire',
              availableDelta: entry.expiryAvailableDelta, lotId: lot.lotId, allocation: entry.expireAllocation });
          }
        }
      },
      returnStock: async (sku, quantity) => { s.offers[sku].stock += quantity; },
      insertCancellation: async (id, cancellation) => {
        if (s.cancellations[id]) throw Error('duplicate synthetic cancellation');
        s.cancellations[id] = structuredClone(cancellation);
      },
      updateOrder: async (id, expected, next, version, at) => {
        const o = order(id); if (o.version !== expected) return false;
        Object.assign(o, { state: structuredClone(next), version, updatedAt: at }); return true;
      },
      audit: async record => { s.audits.push(structuredClone(record)); },
    };
    return Object.fromEntries(Object.entries(methods).map(([name, fn]) => [name, async (...args) => {
      const value = await fn(...args);
      if (control.fault === name) throw Object.assign(Error('synthetic injected failure'), { code: 'INJECTED' });
      return value;
    }]));
  }
  const store = {
    async read(work) { const unlock = await acquire(); try { return structuredClone(await work(repository(structuredClone(state)))); } finally { unlock(); } },
    async begin() {
      const unlock = await acquire(), draft = structuredClone(state);
      return { repo: repository(draft),
        async commit() {
          if (control.commit === 'before') throw Error('synthetic commit failure');
          state = structuredClone(draft);
          if (control.commit === 'after') throw Error('synthetic lost ACK');
        },
        async rollback() { if (control.rollbackFail) throw Error('synthetic rollback lost ACK'); },
        async release() { control.releases++; unlock(); },
      };
    },
  };
  return { store, control, get state() { return state; } };
}
module.exports = { fixture };
