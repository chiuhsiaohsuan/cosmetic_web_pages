import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Meta, Title } from '@angular/platform-browser';
import { DEFAULT_SHARE_IMAGE, pageMeta } from './page-meta';

@Component({ selector: 'app-meta-host', template: '' })
class MetaHost {
  readonly set = pageMeta();
}

describe('pageMeta', () => {
  it('sets title, description, canonical and share tags, and puts the old ones back when the page closes', () => {
    const title = TestBed.inject(Title), meta = TestBed.inject(Meta);
    // Other specs in the same run may leave tags behind; start from a page without them.
    document.querySelectorAll('link[rel="canonical"]').forEach((link) => link.remove());
    meta.removeTag('property="og:image"');
    title.setTitle('承檍生技｜美妝・保養・美容');
    meta.updateTag({ name: 'description', content: '網站描述' });
    const f = TestBed.createComponent(MetaHost);
    f.componentInstance.set({ title: '精華任選 2 件', path: '/offers/12', description: '每組 NT$1,500', image: 'https://api.example.test/api/v2/catalog/assets/3' });
    expect(title.getTitle()).toBe('精華任選 2 件｜承檍');
    expect(meta.getTag('name="description"')!.content).toBe('每組 NT$1,500');
    expect(meta.getTag('property="og:url"')!.content).toBe('https://chengyi-group.com.tw/offers/12');
    expect(meta.getTag('property="og:image"')!.content).toBe('https://api.example.test/api/v2/catalog/assets/3');
    expect(document.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe('https://chengyi-group.com.tw/offers/12');
    f.componentInstance.set({ title: '優惠組合', path: '/offers', description: '組合價' });
    expect(meta.getTag('property="og:image"')!.content).toBe(DEFAULT_SHARE_IMAGE);
    f.destroy();
    expect(title.getTitle()).toBe('承檍生技｜美妝・保養・美容');
    expect(meta.getTag('name="description"')!.content).toBe('網站描述');
    expect(meta.getTag('property="og:image"')).toBeNull();
    expect(document.querySelector('link[rel="canonical"]')).toBeNull();
  });
});
