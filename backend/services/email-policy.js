'use strict';
const policy = require('../../shared/email-policy.json');
const pattern = new RegExp(policy.pattern);
function normalizeEmail(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  const email = value.trim().toLowerCase();
  return email.length <= policy.maxLength && pattern.test(email) && !email.includes('..')
    ? email
    : null;
}
module.exports = { EMAIL_MAX_LENGTH: policy.maxLength, normalizeEmail };
