import { TestBed } from '@angular/core/testing';
import { ShareButtons } from './share-buttons';

describe('share buttons', () => {
  afterEach(() => vi.restoreAllMocks());

  it('share the API share page on LINE and Facebook, and copy it', async () => {
    const f = TestBed.createComponent(ShareButtons);
    f.componentRef.setInput('path', 'products/12');
    f.detectChanges();
    const url = f.componentInstance.url();
    expect(url).toMatch(/\/api\/share\/products\/12$/);
    const links = [...f.nativeElement.querySelectorAll('a')].map((a: HTMLAnchorElement) => a.getAttribute('href'));
    expect(links).toEqual([
      'https://social-plugins.line.me/lineit/share?url=' + encodeURIComponent(url),
      'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url),
    ]);
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    await f.componentInstance.copy();
    f.detectChanges();
    expect(write).toHaveBeenCalledWith(url);
    expect(f.nativeElement.querySelector('button').getAttribute('aria-label')).toBe('已複製連結');
    expect(f.nativeElement.querySelector('.copied').textContent).toBe('已複製');
  });
});
