const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const multer = require('multer');
const sharp = require('sharp');

const root = path.resolve(process.env.UPLOAD_ROOT || path.join(__dirname, '../uploads'));
// New SKU assets stay OUTSIDE the /uploads static root until a separately authorized reader serves them.
const skuPrivateRoot = root + '.sku-private';
const maxBytes = 5 * 1024 * 1024;
const formats = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' };
function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function resolveStored(image, storageRoot = root) {
  if (typeof image !== 'string') return null;
  const relative = image.replace(/^\/?uploads\//, '');
  if (!/^(products|articles|product-detail-images|home-banners|storefront|review-photos)\/[a-zA-Z0-9_.-]+$/.test(relative))
    return null;
  const target = path.resolve(storageRoot, relative);
  return target.startsWith(storageRoot + path.sep) ? target : null;
}
async function remove(images, storageRoot = root) {
  for (const image of images.filter(Boolean)) {
    const target = resolveStored(image, storageRoot);
    if (!target) continue;
    try {
      await fs.unlink(target);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
/** Compression for resized pictures (the re-encode keeps the uploaded format). */
const RESIZED_OUTPUT = { jpeg: { quality: 82, mozjpeg: true }, webp: { quality: 80 }, png: { compressionLevel: 9 } };
/**
 * resize { width, height }: crop to that shape from the centre and shrink to at most that size (never enlarged), for
 * pictures shown at one fixed shape (小卡片 16:9). Without it the picture keeps its size, as before.
 * shrink { maxEdge }: keep the shape, shrink the longest side to at most maxEdge and save as WebP (首頁輪播大圖).
 * Otherwise a picture wider than MAX_WIDTH is narrowed to it (same shape and format; long 商品詳情 pictures keep their
 * full height), so a phone photo does not slow the shop down. Narrower pictures are only re-encoded, as before.
 */
const MAX_WIDTH = 1600;
const SHRUNK_OUTPUT = { quality: 82, effort: 5 };
function uploader(directory, field, multiple = false, { storageRoot = root, resize = null, shrink = null } = {}) {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: multiple ? 10 : 1,
      fields: 30,
      fieldSize: 2 * 1024 * 1024,
      parts: 40,
    },
    fileFilter(req, file, cb) {
      cb(
        formats[file.mimetype] ? null : invalid('僅接受 PNG、JPEG 或 WebP 圖片'),
        !!formats[file.mimetype],
      );
    },
  });
  const parse = multiple ? parser.array(field, 10) : parser.single(field);
  return (req, res, next) =>
    parse(req, res, async (error) => {
      if (error)
        return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : error.status || 400).json({
          message:
            error.code === 'LIMIT_FILE_SIZE'
              ? '每張圖片不得超過 5 MiB'
              : error.status
                ? error.message
                : '上傳檔案數量或表單格式錯誤',
        });
      const files = multiple ? req.files || [] : req.file ? [req.file] : [];
      req.newImages = [];
      try {
        const prepared = [];
        for (const file of files) {
          const b = file.buffer,
            format = formats[file.mimetype];
          const signature =
            format === 'png'
              ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
              : format === 'jpeg'
                ? b[0] === 255 && b[1] === 216 && b[2] === 255
                : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
          if (!signature) throw invalid('圖片內容與格式不符');
          const decoder = sharp(file.buffer, { limitInputPixels: 16_000_000, failOn: 'warning' });
          let metadata, buffer;
          try {
            metadata = await decoder.metadata();
            if (metadata.format !== formats[file.mimetype] || (metadata.pages || 1) > 1)
              throw invalid('圖片格式與宣告不符，或為不支援的動態圖片');
            const oriented = decoder.rotate();
            buffer = resize
              ? await oriented.resize({ width: resize.width, height: resize.height, fit: 'cover', position: 'centre', withoutEnlargement: true })
                  .toFormat(metadata.format, RESIZED_OUTPUT[metadata.format]).toBuffer()
              : shrink
                ? await oriented.resize({ width: shrink.maxEdge, height: shrink.maxEdge, fit: 'inside', withoutEnlargement: true })
                    .webp(SHRUNK_OUTPUT).toBuffer()
                : metadata.width > MAX_WIDTH
                  ? await oriented.resize({ width: MAX_WIDTH, withoutEnlargement: true }).toFormat(metadata.format, RESIZED_OUTPUT[metadata.format]).toBuffer()
                  : await oriented.toFormat(metadata.format).toBuffer();
          } catch {
            throw invalid('圖片內容無效，請使用靜態 PNG、JPEG 或 WebP（最多 1600 萬像素）');
          }
          if (buffer.length > maxBytes) throw invalid('重新編碼後圖片超過 5 MiB', 413);
          const extension = shrink ? 'webp' : metadata.format === 'jpeg' ? 'jpg' : metadata.format;
          prepared.push({ file, buffer, filename: crypto.randomUUID() + '.' + extension });
        }
        await fs.mkdir(path.join(storageRoot, directory), { recursive: true });
        for (const { file, buffer, filename } of prepared) {
          file.filename = filename;
          file.path = path.join(storageRoot, directory, filename);
          file.storedPath = directory + '/' + filename;
          try {
            await fs.writeFile(file.path, buffer, { flag: 'wx' });
          } catch (e) {
            if (e.code !== 'EEXIST') await fs.unlink(file.path).catch(() => {});
            throw e;
          }
          req.newImages.push(file.storedPath);
          delete file.buffer;
        }
        // Handlers mark committed only after DB commit. Clean every handled failure,
        // including validation, missing rows and SQL errors, without touching old files.
        res.once('finish', () => {
          if (!req.uploadsCommitted) remove(req.newImages, storageRoot).catch(console.error);
        });
        next();
      } catch (e) {
        try {
          await remove(req.newImages, storageRoot);
        } catch (cleanupError) {
          console.error('Upload cleanup failed', cleanupError);
        }
        res
          .status(e.status || 500)
          .json({ message: e.status ? e.message : '圖片儲存失敗，請重試' });
      }
    });
}
function operation(work) {
  return async (req, res) => {
    let outcome;
    try {
      outcome = await work(req);
      req.uploadsCommitted = true;
    } catch (e) {
      if(e.code==='COMMIT_UNKNOWN'){
        // A committed row may already reference these files. Preserve them for review.
        req.uploadsCommitted=true;
        return res.status(503).json({code:'COMMIT_UNKNOWN',message:'儲存結果不明，請先查核，勿重複提交'});
      }
      try {
        await remove(req.newImages || []);
      } catch (cleanupError) {
        console.error('Upload cleanup failed', cleanupError);
      }
      if (!e.status) console.error(e);
      return res
        .status(e.status || 500)
        .json({ message: e.status ? e.message : '資料儲存失敗，請重試' });
    }
    // Old images are removed only after the new DB state is committed.
    try {
      await remove(outcome.oldImages || []);
    } catch (e) {
      console.error('Old image cleanup failed', e);
    }
    res.status(outcome.status || 200).json(outcome.body || { message: '儲存成功' });
  };
}
/**
 * Browser cache for a public product picture (/api/v2/catalog/assets/:id, /api/points-mall/assets/:id). An asset id
 * always names the same file, so pages need not download it again; an hour keeps a picture of a product that was
 * taken off sale from lingering long.
 */
const PUBLIC_ASSET_CACHE = 'public, max-age=3600';
/** Uploaded files (/uploads) have random, never reused names: cached for a week. */
const UPLOADS_MAX_AGE_MS = 7 * 86400 * 1000;
module.exports = { root, skuPrivateRoot, resolveStored, maxBytes, uploader, operation, remove, PUBLIC_ASSET_CACHE, UPLOADS_MAX_AGE_MS };
