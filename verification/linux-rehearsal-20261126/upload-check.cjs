// Linux upload/Sharp verification. Runs inside the container as the service user.
// Usage: UPLOAD_ROOT=/var/lib/cosmetic/uploads node upload-check.cjs  (cwd: /srv/release/backend)
const path = require('path');
const fs = require('fs');
const backend = process.cwd();
const sharp = require(path.join(backend, 'node_modules/sharp'));
const express = require(path.join(backend, 'node_modules/express'));
const uploads = require(path.join(backend, 'services/uploads'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

(async () => {
  check('UPLOAD_ROOT outside release', !uploads.root.startsWith('/srv/release'), uploads.root);
  // 1) Sharp encode/decode round trip for each format.
  const base = sharp({ create: { width: 64, height: 48, channels: 3, background: '#456' } });
  const images = {
    png: await base.clone().png().toBuffer(),
    jpeg: await base.clone().jpeg().toBuffer(),
    webp: await base.clone().webp().toBuffer(),
  };
  for (const [fmt, buf] of Object.entries(images)) {
    const m = await sharp(buf).metadata();
    check(`sharp ${fmt} encode/decode`, m.format === fmt && m.width === 64 && m.height === 48, `${buf.length} bytes`);
  }
  const converted = await sharp(images.png).webp().toBuffer();
  check('sharp png->webp convert', (await sharp(converted).metadata()).format === 'webp');

  // 2) Real uploader middleware over HTTP.
  const app = express();
  app.post('/ok', uploads.uploader('products', 'image', true), (req, res) => { req.uploadsCommitted = true; res.json({ stored: req.newImages }); });
  app.post('/fail', uploads.uploader('products', 'image', true), (req, res) => res.status(500).json({ stored: req.newImages }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const url = p => `http://127.0.0.1:${server.address().port}${p}`;
  const send = async (p, files) => {
    const form = new FormData();
    for (const [name, buf, type] of files) form.append('image', new Blob([buf], { type }), name);
    const r = await fetch(url(p), { method: 'POST', body: form });
    return { status: r.status, body: await r.json() };
  };
  const ok = await send('/ok', [['a.png', images.png, 'image/png'], ['b.jpg', images.jpeg, 'image/jpeg'], ['c.webp', images.webp, 'image/webp']]);
  check('upload 3 formats accepted', ok.status === 200 && ok.body.stored.length === 3, JSON.stringify(ok.body.stored));
  for (const rel of ok.body.stored || []) {
    const abs = path.join(uploads.root, rel);
    const st = fs.statSync(abs);
    check(`stored ${path.extname(rel)} readable/decodable`, (await sharp(fs.readFileSync(abs)).metadata()).width === 64, `mode ${(st.mode & 0o777).toString(8)}`);
    check(`stored ${path.extname(rel)} not world-writable`, (st.mode & 0o002) === 0);
  }
  const fake = await send('/ok', [['x.png', Buffer.from('not an image at all'), 'image/png']]);
  check('fake PNG rejected', fake.status === 400, fake.body.message);
  const gif = await send('/ok', [['x.gif', Buffer.from('GIF89a'), 'image/gif']]);
  check('GIF rejected by type', gif.status === 400, gif.body.message);
  const big = await send('/ok', [['big.png', Buffer.alloc(6 * 1024 * 1024, 1), 'image/png']]);
  check('>5 MiB rejected', big.status === 413, big.body.message);
  const before = fs.readdirSync(path.join(uploads.root, 'products')).length;
  const failed = await send('/fail', [['d.png', images.png, 'image/png']]);
  await new Promise(r => setTimeout(r, 300));
  const after = fs.readdirSync(path.join(uploads.root, 'products')).length;
  check('uncommitted upload cleaned up', failed.status === 500 && after === before, `files ${before} -> ${after}`);
  server.close();

  // 3) Private sibling directory exists and is service-only.
  const priv = uploads.skuPrivateRoot;
  fs.mkdirSync(priv, { recursive: true });
  fs.writeFileSync(path.join(priv, 'probe'), 'x', { mode: 0o600 });
  check('private root writable by service user', fs.readFileSync(path.join(priv, 'probe'), 'utf8') === 'x', priv);

  fs.writeFileSync('/tmp/upload-check.json', JSON.stringify({ root: uploads.root, results }, null, 2));
  process.exitCode = results.every(r => r.ok) ? 0 : 1;
})().catch(e => { console.error('FAIL unexpected', e); process.exitCode = 1; });
