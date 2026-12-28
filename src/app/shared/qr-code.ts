import qrcode from 'qrcode-generator';

/** QR Code for a link: medium error correction (still scans when printed small or slightly smudged). */
function make(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  return qr;
}

/** An <img>-ready picture of the QR Code (SVG data URL, scales without blurring). */
export function qrDataUrl(text: string): string {
  if (!text) return '';
  const svg = make(text).createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Downloads the QR Code as a print-ready PNG (white background, quiet zone around it, about 1000 px). */
export function downloadQrPng(text: string, fileName: string): Promise<void> {
  const qr = make(text), count = qr.getModuleCount();
  const cell = Math.max(8, Math.floor(1000 / (count + 8))), margin = cell * 4, size = count * cell + margin * 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('canvas'));
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) ctx.fillRect(margin + c * cell, margin + r * cell, cell, cell);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) return reject(new Error('png'));
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    resolve();
  }, 'image/png'));
}
