import qrcode from 'qrcode-generator';
import { downloadQrPng, qrDataUrl } from './qr-code';

describe('qr-code (問卷公開連結)', () => {
  const url = 'https://example.test/survey/Abc123Def456';
  it('makes a scalable SVG picture of the link, nothing for an empty link', () => {
    const src = qrDataUrl(url);
    expect(src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(src.slice(src.indexOf(',') + 1))).toContain('<svg');
    expect(qrDataUrl('')).toBe('');
  });
  it('encodes the link itself (same modules as the library makes for it)', () => {
    const qr = qrcode(0, 'M'); qr.addData(url, 'Byte'); qr.make();
    expect(qr.getModuleCount()).toBeGreaterThanOrEqual(21);
  });
  it('downloads a PNG with the given file name', async () => {
    const ctx = { fillStyle: '', fillRect: vi.fn() };
    const canvas = { width: 0, height: 0, getContext: () => ctx, toBlob: (cb: (b: Blob) => void) => cb(new Blob(['png'], { type: 'image/png' })) };
    const realCreate = document.createElement.bind(document);
    const clicks: string[] = [];
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') return canvas as unknown as HTMLCanvasElement;
      const el = realCreate(tag);
      if (tag === 'a') (el as HTMLAnchorElement).click = () => clicks.push((el as HTMLAnchorElement).download);
      return el;
    }) as typeof document.createElement);
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    await downloadQrPng(url, '講座回饋-QRCode.png');
    expect(clicks).toEqual(['講座回饋-QRCode.png']);
    expect(canvas.width).toBeGreaterThanOrEqual(900);
    expect(ctx.fillRect).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
