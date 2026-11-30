'use strict';
// Browser origins allowed to call the API with credentials.
// Development origins are never allowed when NODE_ENV=production.
const PRODUCTION_ORIGINS = Object.freeze(['https://chengyi-group.com.tw']);
const DEVELOPMENT_ORIGINS = Object.freeze([
  'http://localhost:4200',
  'http://dev.chengyi-group.com.tw:4200',
]);

function allowedOrigins(env = process.env) {
  return env.NODE_ENV === 'production'
    ? [...PRODUCTION_ORIGINS]
    : [...DEVELOPMENT_ORIGINS, ...PRODUCTION_ORIGINS];
}

module.exports = { allowedOrigins, PRODUCTION_ORIGINS, DEVELOPMENT_ORIGINS };
