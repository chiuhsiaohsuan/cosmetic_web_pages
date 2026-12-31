import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../services/auth';
import { StoredValueOffer } from './stored-value-offer';

const flush = () => new Promise((r) => setTimeout(r));

function setup(user: { role: string } | null) {
  const status = new BehaviorSubject<boolean>(!!user);
  TestBed.configureTestingModule({
    imports: [StoredValueOffer],
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: AuthService, useValue: { loginStatus$: status.asObservable(), getUser: () => user } }],
  });
  const fixture = TestBed.createComponent(StoredValueOffer);
  fixture.detectChanges();
  return { fixture, http: TestBed.inject(HttpTestingController), status };
}
const PLANS = { items: [
  { id: '1', name: '儲值 10,000 送 1,500', payAmount: 10000, bonusAmount: 1500, endDate: null },
  { id: '3', name: '新年儲值', payAmount: 20000, bonusAmount: 0, endDate: '2027-01-31' }] };

describe('StoredValueOffer', () => {
  it('shows the plans on sale to visitors, with a link to 我的儲值金, and asks for no balance', async () => {
    const { fixture, http } = setup(null);
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value/plans')).flush(PLANS);
    await flush(); fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('h2')?.textContent).toBe('儲值享優惠');
    const items = [...el.querySelectorAll('li')].map((li) => [...li.children].map((c) => c.textContent!.trim()));
    expect(items[0]).toEqual(['儲值 10,000 送 1,500', '儲值 NT$ 10,000，可用 NT$ 11,500（含加贈 NT$ 1,500）']);
    expect(items[1]).toEqual(['新年儲值', '儲值 NT$ 20,000，可用 NT$ 20,000', '優惠至 2027/01/31']);
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/member/stored-value');
    expect(el.querySelector('.sv-offer-balance')).toBeNull();
    http.verify();
  });

  it('adds the member balance when a member is signed in', async () => {
    const { fixture, http } = setup({ role: 'member' });
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value/plans')).flush(PLANS);
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value')).flush({ available: true, principal: 9400, bonus: 1600, total: 11000 });
    await flush(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.sv-offer-balance')?.textContent.trim()).toBe('您的儲值金餘額 NT$ 11,000，結帳時可勾選使用。');
    http.verify();
  });

  it('shows nothing when no plan is on sale or the API fails', async () => {
    const { fixture, http } = setup(null);
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value/plans')).flush({ code: 'COMMERCE_DISABLED' }, { status: 503, statusText: 'x' });
    await flush(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });
});
