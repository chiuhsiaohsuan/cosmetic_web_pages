const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { allowedOrigins } = require('../services/cors-origins');

test('production allows only the public site origin', () => {
  assert.deepEqual(allowedOrigins({ NODE_ENV: 'production' }), ['https://chengyi-group.com.tw']);
});

test('non-production keeps development origins and the public site', () => {
  for (const NODE_ENV of [undefined, 'development', 'test']) {
    const origins = allowedOrigins({ NODE_ENV });
    assert.ok(origins.includes('http://localhost:4200'));
    assert.ok(origins.includes('http://dev.chengyi-group.com.tw:4200'));
    assert.ok(origins.includes('https://chengyi-group.com.tw'));
  }
});

test('server.js in production answers CORS preflight only for the public site', () => {
  // Load the real app in a separate process so NODE_ENV=production applies at module load.
  const script = `
    const app = require(${JSON.stringify(path.join(__dirname, '..', 'server.js'))});
    const server = app.listen(0, '127.0.0.1', async () => {
      const result = {};
      for (const origin of ['https://chengyi-group.com.tw', 'http://localhost:4200', 'http://dev.chengyi-group.com.tw:4200', 'https://www.chengyi-group.com.tw']) {
        const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/commerce/booking-requests', { method: 'OPTIONS',
          headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'X-Booking-Client,X-Line-Id-Token' } });
        result[origin] = r.headers.get('access-control-allow-origin');
      }
      // Exit right after writing; closing handles first trips a libuv assertion on Windows.
      process.stdout.write(JSON.stringify(result) + '\\n', () => process.exit(0));
    });`;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'production',
    COSMETIC_ENV_FILE: path.join(__dirname, 'no-such-env-file'), JWT_SECRET: 'cors-test-only-' + 'x'.repeat(40),
    DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'cosmetic_v2', DB_USER: 'none', DB_PASSWORD: 'none' };
  const run = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8', timeout: 30000 });
  // The child may hit a Windows-only libuv assertion while exiting after fetch; judge by the
  // result it printed, and surface stderr if no result was produced.
  const line = (run.stdout || '').split('\n').find(l => l.startsWith('{'));
  assert.ok(line, 'no preflight result from child process:\n' + run.stderr);
  const result = JSON.parse(line);
  assert.equal(result['https://chengyi-group.com.tw'], 'https://chengyi-group.com.tw');
  assert.equal(result['http://localhost:4200'], null);
  assert.equal(result['http://dev.chengyi-group.com.tw:4200'], null);
  assert.equal(result['https://www.chengyi-group.com.tw'], null);
});
