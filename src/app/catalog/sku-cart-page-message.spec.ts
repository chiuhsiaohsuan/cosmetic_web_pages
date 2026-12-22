import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SkuCartPage } from './sku-cart-page';

describe('購物車頁的狀態訊息', () => {
  afterEach(() => vi.useRealTimers());

  it('「購物車已更新」 goes away after a few seconds; a newer message gets its own few seconds', async () => {
    TestBed.configureTestingModule({ imports: [SkuCartPage], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(SkuCartPage);
    await f.whenStable();
    vi.useFakeTimers();
    const store = f.componentInstance.store;
    store.message.set('購物車已更新');
    TestBed.tick();
    vi.advanceTimersByTime(3000);
    expect(store.message()).toBe('購物車已更新');
    store.message.set('已加入購物車');
    TestBed.tick();
    vi.advanceTimersByTime(3000);
    expect(store.message()).toBe('已加入購物車');
    vi.advanceTimersByTime(600);
    expect(store.message()).toBe('');
  });
});
