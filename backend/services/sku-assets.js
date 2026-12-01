'use strict';
const R = require('./sku-repository'),
  V = require('./sku-validation');
async function stage(c, file, { actor, key, now = new Date() }) {
  if (
    !file ||
    !/^products\/[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(file.storedPath) ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.mime) ||
    !Number.isSafeInteger(file.bytes) ||
    file.bytes < 1 ||
    file.bytes > 5242880 ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  )
    V.fail('SKU_IMAGE_INVALID', '圖片須經正式上傳驗證', 422);
  const input = { mime: file.mime, bytes: file.bytes, sha256: file.sha256 },
    r = await R.beginRequest(c, actor, key, 'asset', input);
  if (r.result) return { ...r.result, replayed: true };
  await c.query(
    "INSERT INTO product_media_assets(stored_path,mime,byte_size,sha256,status,created_by,upload_request_key,created_at,version) VALUES(?,?,?,?,'staged',?,?,?,1)",
    [file.storedPath, file.mime, file.bytes, file.sha256, actor, r.key, R.nowSql(now)],
  );
  const id = await R.lastId(c, 'asset');
  return R.finish(c, r, { assetId: id, status: 'staged', storedPath: file.storedPath });
}
// No garbage collector or physical delete is implemented. Staged/unknown/shared assets stay intact.
module.exports = { stage };
