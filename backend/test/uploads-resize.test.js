'use strict';
// 小卡片 pictures: cropped to 16:9 and shrunk to at most 800×450; small pictures are never enlarged; other uploads keep their size.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express');
const sharp = require('sharp');
const files = require('../services/uploads');

async function upload(options, image, type = 'image/png') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-resize-'));
  const app = express();
  app.post('/up', files.uploader('storefront', 'image', false, { storageRoot: dir, ...options }), (req, res) => {
    req.uploadsCommitted = true;
    res.json({ stored: req.newImages[0] });
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const form = new FormData();
    form.append('image', new Blob([image], { type }), 'card' + (type === 'image/png' ? '.png' : '.jpg'));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/up`, { method: 'POST', body: form });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    const meta = await sharp(path.join(dir, body.stored)).metadata();
    return { stored: body.stored, width: meta.width, height: meta.height, format: meta.format };
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const picture = (width, height, format = 'png') => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 180, b: 150 } } }).toFormat(format).toBuffer();

test('a large 小卡片 picture is cropped to 16:9 and shrunk to 800×450, keeping its format', async () => {
  const r = await upload({ resize: { width: 800, height: 450 } }, await picture(3000, 3000));
  assert.deepEqual([r.width, r.height, r.format], [800, 450, 'png']);
  assert.match(r.stored, /^storefront\/[0-9a-f-]{36}\.png$/);
  const j = await upload({ resize: { width: 800, height: 450 } }, await picture(2400, 1000, 'jpeg'), 'image/jpeg');
  assert.deepEqual([j.width, j.height, j.format], [800, 450, 'jpeg']);
});

test('a small picture is not enlarged, and uploads without resize keep their size', async () => {
  const small = await upload({ resize: { width: 800, height: 450 } }, await picture(320, 180));
  assert.deepEqual([small.width, small.height], [320, 180]);
  const plain = await upload({}, await picture(1200, 1200));
  assert.deepEqual([plain.width, plain.height], [1200, 1200]);
});

test('a photo wider than 1600px is narrowed to 1600, keeping its shape and format; a long 詳情 picture keeps its height', async () => {
  const photo = await upload({}, await picture(4000, 3000, 'jpeg'), 'image/jpeg');
  assert.deepEqual([photo.width, photo.height, photo.format], [1600, 1200, 'jpeg']);
  const long = await upload({}, await picture(800, 6000));
  assert.deepEqual([long.width, long.height, long.format], [800, 6000, 'png'], 'narrow pictures are not shrunk by height');
  const wideLong = await upload({}, await picture(2000, 7000));
  assert.deepEqual([wideLong.width, wideLong.height], [1600, 5600]);
});
