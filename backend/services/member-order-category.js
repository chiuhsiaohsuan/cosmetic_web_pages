'use strict';
const policy = require('../../shared/member-order-categories.json');
function categoryFor(order) {
  const method = order.payment_method ?? 'bank_transfer';
  const rule = policy.rules.find(
    (r) =>
      r.orderStatuses.includes(order.order_status) &&
      (!r.paymentMethods || r.paymentMethods.includes(method)) &&
      (!r.paymentStatuses || r.paymentStatuses.includes(order.payment_status)),
  );
  return rule?.category ?? 'other';
}
function validCategory(value) {
  return typeof value === 'string' && policy.categories.some((c) => c.id === value);
}
module.exports = { categoryFor, validCategory };
