import { HttpRequest, HttpResponse } from '@angular/common/http';
import { firstValueFrom, of } from 'rxjs';
import { MAX_BYTES, MAX_PIXELS, MAX_SIDE, targetSize, shrinkImage, imageUploadInterceptor } from './image-upload';

describe('image upload scaling', () => {
  it('leaves images that already fit untouched', () => {
    expect(targetSize(1754, 2480, 1_400_000)).toBeNull();
    expect(targetSize(2560, 2560, 3_000_000)).toBeNull();
  });
  it('scales a 5000 × 5000 photo to the longest side limit, under the pixel limit', () => {
    const s = targetSize(5000, 5000, 9_000_000)!;
    expect(s).toEqual({ width: MAX_SIDE, height: MAX_SIDE });
    expect(s.width * s.height).toBeLessThanOrEqual(MAX_PIXELS);
  });
  it('keeps the aspect ratio for a wide banner', () => {
    expect(targetSize(6000, 2000, 2_000_000)).toEqual({ width: 2560, height: 853 });
  });
  it('re-encodes an image that is small in pixels but too heavy in bytes', () => {
    expect(targetSize(2000, 2000, MAX_BYTES + 1)).toEqual({ width: 2000, height: 2000 });
  });
});

describe('image upload processing', () => {
  const close = vi.fn();
  const drawImage = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 5000, height: 5000, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); close.mockClear(); drawImage.mockClear(); });

  it('reduces dimensions again when quality compression still exceeds the byte limit', async () => {
    const large = new Blob([new Uint8Array(Math.ceil(MAX_BYTES) + 1)], { type: 'image/webp' });
    const small = new Blob(['small'], { type: 'image/webp' });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementationOnce(cb => cb(large))
      .mockImplementationOnce(cb => cb(large))
      .mockImplementationOnce(cb => cb(small));
    const result = await shrinkImage(new File(['source'], 'photo.webp', { type: 'image/webp', lastModified: 123 }));
    expect(result.size).toBeLessThanOrEqual(MAX_BYTES);
    expect(result.name).toBe('photo.webp');
    expect(result.lastModified).toBe(123);
    expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 1920, 1920);
    expect(close).toHaveBeenCalledOnce();
  });

  it('preserves repeated fields and filenames without mutating the original form', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) => cb(new Blob(['scaled'], { type })));
    const body = new FormData();
    body.append('data', '{"title":"商品"}');
    body.append('images', new File(['first'], 'first.png', { type: 'image/png' }));
    body.append('images', new File(['second'], 'second.png', { type: 'image/png' }));
    const next = vi.fn().mockReturnValue(of(new HttpResponse({ status: 200 })));
    await firstValueFrom(imageUploadInterceptor(new HttpRequest('POST', '/api/products', body), next));
    const sent = next.mock.calls[0][0].body as FormData;
    expect(sent.get('data')).toBe(body.get('data'));
    expect(sent.getAll('images').map(file => (file as File).name)).toEqual(['first.png', 'second.png']);
    expect((body.get('images') as File).size).toBe(5);
    expect((sent.get('images') as File).size).toBe(6);
    expect(close).toHaveBeenCalledTimes(2);
  });
});
