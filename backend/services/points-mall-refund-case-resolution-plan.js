'use strict';
const SV = require('./sku-validation');

const MAX = 2147483647;
function fail() {
  throw Object.assign(Error('POINTS_REFUND_CASE_RESOLUTION_INVALID'), {
    code: 'POINTS_REFUND_CASE_RESOLUTION_INVALID', status: 409,
  });
}
function points(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX) fail();
  return value;
}
function classification(value, holdOrderId) {
  if (value === 'redeemed' && holdOrderId === null) return { classification: value, holdOrderId };
  if (value === 'reserved' && holdOrderId !== null)
    return { classification: value, holdOrderId: SV.id(holdOrderId, 'sku') };
  fail();
}
function normalizeExisting(entry) {
  SV.fields(entry, ['classification', 'holdOrderId', 'points']);
  return { ...classification(entry.classification, entry.holdOrderId), points: points(entry.points) };
}
function plan({ unresolvedPoints, sourceLotId, existing, entries }) {
  if (!Number.isSafeInteger(unresolvedPoints) || unresolvedPoints < 1 || unresolvedPoints > MAX ||
      !Array.isArray(existing) || !Array.isArray(entries) || entries.length < 1 || entries.length > 100)
    fail();
  sourceLotId = SV.id(sourceLotId);
  const prior = existing.map(normalizeExisting);
  let classifiedPoints = 0;
  for (const entry of prior) {
    classifiedPoints += entry.points;
    if (!Number.isSafeInteger(classifiedPoints) || classifiedPoints > unresolvedPoints) fail();
  }
  const additions = entries.map(entry => {
    SV.fields(entry, ['classification', 'holdOrderId', 'points', 'reason']);
    const category = classification(entry.classification, entry.holdOrderId);
    const reason = SV.text(entry.reason, 500);
    return { ...category, sourceLotId, points: points(entry.points), reason };
  });
  let addedPoints = 0;
  for (const entry of additions) {
    addedPoints += entry.points;
    if (!Number.isSafeInteger(addedPoints) || classifiedPoints + addedPoints > unresolvedPoints) fail();
  }
  classifiedPoints += addedPoints;
  const remainingPoints = unresolvedPoints - classifiedPoints;
  return { entries: additions, classifiedPoints, remainingPoints,
    status: remainingPoints === 0 ? 'resolved' : 'open' };
}

module.exports = { plan };
