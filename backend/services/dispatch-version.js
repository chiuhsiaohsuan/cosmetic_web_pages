'use strict';

const { createHash } = require('node:crypto');

// A content version, not a timestamp or a credential. Include only reviewed delivery
// fields: unrelated order edits and second-resolution updated_at must not conflict.
function dispatchVersion(orderId, shipment) {
  if (!shipment) return null;
  const snapshot = [
    'dispatch-v1', String(orderId), String(shipment.id),
    shipment.carrier_name ?? '', shipment.carrier_code ?? '',
    shipment.tracking_number ?? '', shipment.tracking_url ?? '',
  ];
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

module.exports = { dispatchVersion };
