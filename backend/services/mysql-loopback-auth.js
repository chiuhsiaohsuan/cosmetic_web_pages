'use strict';
// mysql2 >= 3.25 refuses to fetch MySQL's RSA public key over a non-TLS connection. MySQL 8.4's
// caching_sha2_password needs that key for the first login after every MySQL restart (the fast-auth
// cache is empty), so the API could not start after a reboot. On a loopback connection no network
// path exists to tamper with the key, so allow the retrieval there only; remote hosts keep the
// secure default (use TLS or serverPublicKey).
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function loopbackAuthOptions(host) {
  return LOOPBACK.has(String(host || '').trim().toLowerCase()) ? { allowPublicKeyRetrieval: true } : {};
}

module.exports = { loopbackAuthOptions };
