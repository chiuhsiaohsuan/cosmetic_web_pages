import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { defer, switchMap } from 'rxjs';

/**
 * Large photos (e.g. 5000 × 5000 from a designer) are scaled down in the browser before upload, so they pass the
 * server's safety limits (16 million pixels, 5 MiB) without anyone resizing them by hand. Images that are already
 * small enough are sent untouched. The server still checks every image.
 */
export const MAX_SIDE = 2560;
export const MAX_PIXELS = 12_000_000;
export const MAX_BYTES = 4.8 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** The size to scale to, or null when the image can stay as it is. */
export function targetSize(width: number, height: number, bytes: number): { width: number; height: number } | null {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  if (scale >= 1 && bytes <= MAX_BYTES) return null;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function encode(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

/** A smaller copy of an oversized PNG / JPEG / WebP, or the same file when no change is needed. */
export async function shrinkImage(file: File): Promise<File> {
  if (!TYPES.includes(file.type) || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { return file; } // not decodable here: let the server give its message
  try {
    const size = targetSize(bitmap.width, bitmap.height, file.size);
    if (!size) return file;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    // Keep the format; a PNG that is still too large becomes WebP (keeps transparency, much smaller).
    let type = file.type;
    let blob = await encode(canvas, type, type === 'image/png' ? undefined : 0.9);
    if (blob && blob.size > MAX_BYTES && type === 'image/png') { type = 'image/webp'; blob = await encode(canvas, type, 0.9); }
    if (blob && blob.size > MAX_BYTES && type !== 'image/png') blob = await encode(canvas, type, 0.8);
    if (!blob || blob.type !== type) return file; // the browser could not encode this type: send the original
    // Quality alone cannot guarantee the byte limit for detailed images.
    while (blob.size > MAX_BYTES) {
      if (canvas.width === 1 && canvas.height === 1) {
        throw new HttpErrorResponse({ status: 413, error: { message: '圖片壓縮後仍過大，請改用較小的圖片。' } });
      }
      canvas.width = Math.max(1, Math.floor(canvas.width * 0.75));
      canvas.height = Math.max(1, Math.floor(canvas.height * 0.75));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await encode(canvas, type, 0.8);
      if (!blob || blob.type !== type) return file;
    }
    const name = type === file.type ? file.name : file.name.replace(/\.[^.]+$/, '') + '.webp';
    return new File([blob], name, { type, lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}

/** Every image in an outgoing FormData is passed through shrinkImage(); other requests are untouched. */
export const imageUploadInterceptor: HttpInterceptorFn = (req, next) => {
  const body = req.body;
  if (typeof FormData === 'undefined' || !(body instanceof FormData)) return next(req);
  const images = [...body.entries()].filter(([, v]) => v instanceof File && TYPES.includes(v.type));
  if (!images.length) return next(req);
  return defer(
    async () => {
      const out = new FormData();
      for (const [key, value] of body.entries()) {
        if (value instanceof File && TYPES.includes(value.type)) {
          const small = await shrinkImage(value);
          out.append(key, small, small.name);
        } else out.append(key, value);
      }
      return out;
    },
  ).pipe(switchMap((out) => next(req.clone({ body: out }))));
};
