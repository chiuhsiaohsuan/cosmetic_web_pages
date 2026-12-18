import { TestBed } from '@angular/core/testing';
import { ReviewPhotos, reviewPhotoUrl } from './review-photos';

describe('ReviewPhotos', () => {
  it('reads pictures from the storefront, the writer\'s own or 後台 address', () => {
    expect(reviewPhotoUrl('public', '7')).toMatch(/\/reviews\/photos\/7$/);
    expect(reviewPhotoUrl('member', '7')).toMatch(/\/member\/reviews\/photos\/7$/);
    expect(reviewPhotoUrl('admin', '7')).toMatch(/\/admin\/reviews\/photos\/7$/);
  });
  it('shows a thumbnail per picture and a remove button only for the writer', () => {
    const f = TestBed.createComponent(ReviewPhotos);
    f.componentRef.setInput('ids', ['1', '2']);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelectorAll('img').length).toBe(2);
    expect(el.querySelector('button.remove')).toBeNull();
    let removed = '';
    f.componentInstance.remove.subscribe((id) => (removed = id));
    f.componentRef.setInput('removable', true);
    f.componentRef.setInput('scope', 'member');
    f.detectChanges();
    (el.querySelectorAll('button.remove')[1] as HTMLButtonElement).click();
    expect(removed).toBe('2');
    expect(el.querySelector('img')!.getAttribute('src')).toMatch(/member\/reviews\/photos\/1$/);
  });
});
