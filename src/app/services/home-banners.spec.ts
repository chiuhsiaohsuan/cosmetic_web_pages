import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { DEFAULT_HOME_BANNERS, HomeBannerService } from './home-banners';
import { environment } from '../../enviroments/enviroment';

describe('HomeBannerService.imageUrl', () => {
  const service = () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    return TestBed.inject(HomeBannerService);
  };

  it('serves the built-in posters as compressed WebP, including the old .png names kept in the database', () => {
    const s = service();
    expect(s.imageUrl('2026海報(1).png')).toBe('/2026海報(1).webp');
    expect(s.imageUrl('2026海報(4).png')).toBe('/2026海報(4).webp');
    expect(s.imageUrl('2026海報(2).webp')).toBe('/2026海報(2).webp');
    expect(DEFAULT_HOME_BANNERS.slice(0, 4).every((b) => b.image.endsWith('.webp'))).toBe(true);
    expect(s.imageUrl('海鑽石KV.jpg')).toBe('/海鑽石KV.jpg');
  });

  it('keeps uploaded banners under uploads and refuses other paths', () => {
    const s = service();
    expect(s.imageUrl('home-banners/abc-1.webp')).toBe(`${environment.imageUrl}/uploads/home-banners/abc-1.webp`);
    expect(s.imageUrl('2026海報(5).png')).toBe('');
    expect(s.imageUrl('../secret.png')).toBe('');
  });
});
