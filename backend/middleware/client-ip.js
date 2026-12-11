'use strict';
// The visitor's real IP for req.ip (rate limits and audit records).
//
// Production traffic arrives Cloudflare -> cloudflared -> Nginx (127.0.0.1) -> Express, so the socket address is
// always the local proxy and every visitor would share one rate-limit bucket. Nginx resolves the visitor from
// Cloudflare's CF-Connecting-IP (real_ip_header, trusting only the local cloudflared), then sends it to Express as
// X-Real-IP, overwriting whatever the visitor sent; it also clears CF-Connecting-IP. So X-Real-IP is used only when
// the request came from this machine (the proxy); a request that reaches Express from anywhere else keeps its
// socket address. Port 3000 is closed to the network, which keeps that boundary (production precheck, section G).
const net = require('node:net');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function clientIp(req) {
  const peer = req.socket?.remoteAddress || '';
  const header = req.headers['x-real-ip'];
  if (LOOPBACK.has(peer) && typeof header === 'string') {
    const ip = header.trim();
    if (net.isIP(ip)) return ip;
  }
  return null;
}

function clientIpMiddleware(req, res, next) {
  const ip = clientIp(req);
  if (ip) Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
  next();
}

module.exports = { clientIp, clientIpMiddleware };
