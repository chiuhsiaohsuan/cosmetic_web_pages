import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { FavoriteButton, FavoritesStore } from './favorites';
import { CartService } from '../services/cart';
import { ConfirmRemove } from '../shared/confirm-remove';
import { environment } from '../../enviroments/enviroment';

const BASE = environment.apiUrl + '/v2/favorites';

describe('收藏清單', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('a member loads the list, and ♡ adds then removes', async () => {
    TestBed.inject(CartService).isMember.set(true);
    const store = TestBed.inject(FavoritesStore);
    TestBed.tick();
    http.expectOne(BASE).flush({ familyIds: ['3'] });
    const f = TestBed.createComponent(FavoriteButton);
    f.componentRef.setInput('familyId', '7');
    f.detectChanges();
    const btn: HTMLButtonElement = f.nativeElement.querySelector('button');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.click();
    const put = http.expectOne(BASE + '/7');
    expect(put.request.method).toBe('PUT');
    put.flush({ familyId: '7', favorite: true });
    await Promise.resolve();
    await f.whenStable();
    f.detectChanges();
    expect(store.ids()).toEqual(['7', '3']);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    btn.click();
    http.expectOne((r) => r.url === BASE + '/7' && r.method === 'DELETE').flush({ familyId: '7', favorite: false });
    await f.whenStable();
    expect(store.ids()).toEqual(['3']);
  });

  it('a guest is sent to sign in, nothing is saved', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const f = TestBed.createComponent(FavoriteButton);
    f.componentRef.setInput('familyId', '7');
    f.detectChanges();
    f.nativeElement.querySelector('button').click();
    expect(navigate).toHaveBeenCalledWith(['/login'], expect.anything());
    http.expectNone(BASE + '/7');
  });

  it('the remove dialog offers 移入收藏 instead of 取消 for a member\'s product', () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    const f = TestBed.createComponent(ConfirmRemove);
    f.componentRef.setInput('name', '玫瑰精華');
    f.componentRef.setInput('canFavorite', true);
    f.detectChanges();
    const fav = vi.fn();
    f.componentInstance.favorite.subscribe(fav);
    const keep: HTMLButtonElement = f.nativeElement.querySelector('.keep');
    expect(keep.textContent?.trim()).toBe('移入收藏');
    keep.click();
    expect(fav).toHaveBeenCalled();
  });
});
