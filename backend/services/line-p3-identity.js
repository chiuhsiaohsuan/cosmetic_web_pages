'use strict';
// Compatibility entry point; production and P3 use the same OAuth/Friendship checks.
const { createLineIdentity } = require('./line-oauth-identity');
module.exports = { createP3Identity: createLineIdentity };
