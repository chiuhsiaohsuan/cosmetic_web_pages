import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HomeBannerService } from './home-banners';

describe('HomeBannerService remembered banners', () => {
  beforeEach(() => { localStorage.removeItem('home-banners'); TestBed.configureTestingModule({ providers: [provideHttpClient()] }); });
  afterEach(() => localStorage.removeItem('home-banners'));
  it('keeps the last list shown (id, image, alt) and ignores anything malformed', () => {
    const s = TestBed.inject(HomeBannerService);
    expect(s.remembered()).toBeNull();
    s.remember([{ id: '9', image: 'home-banners/a.webp', alt: '冬季', sortOrder: 10, active: true, version: 1 } as any]);
    expect(s.remembered()).toEqual([{ id: '9', image: 'home-banners/a.webp', alt: '冬季' } as any]);
    localStorage.setItem('home-banners', '[{"id":1}]');
    expect(s.remembered()).toBeNull();
    localStorage.setItem('home-banners', '{oops');
    expect(s.remembered()).toBeNull();
  });
});
