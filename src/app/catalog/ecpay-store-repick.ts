import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { Order, OrderLogistics, StoreChange } from '../services/order';
import { EcpayService, STORE_SERVICES, decodePickedStore, mapUrl } from './ecpay-store';

/**
 * 綠界物流: the pickup store closed (ECPay told us) and the member picks another store of the same chain. The store map
 * sends the member back to this page with ?cvs=…; the choice is sent to the shop, which moves the parcel with ECPay.
 * ref: "o<id>" for a general order, "p<id>" for a points redemption (where the map returns to).
 */
@Component({
  selector: 'app-store-repick',
  template: `
    @if (logistics(); as l) {
      @if (l.needsNewStore) {
        <div class="store-repick" role="alert">
          @if (l.requestedStore; as r) {
            <p>已收到您選擇的新取件門市：<strong>{{ r.name }}</strong>。店家完成更換後，包裹會改送到這家門市。</p>
          } @else {
            <p>原取件門市@if (l.store?.name) {（{{ l.store?.name }}）}目前無法收件，請重新選擇同一家超商的取件門市。</p>
            <button type="button" (click)="pick(l)" [disabled]="busy()">重新選擇門市</button>
          }
        </div>
      }
    }
    @if (message()) { <p class="store-repick-message" role="status">{{ message() }}</p> }
  `,
  styles: `
    .store-repick { border: 1px solid #e7c3bb; background: #fdf6f4; border-radius: 10px; padding: 12px 14px; margin: 8px 0; display: grid; gap: 8px; }
    .store-repick p, .store-repick-message { margin: 0; }
    .store-repick button { justify-self: start; }
  `,
})
export class StoreRepick implements OnInit {
  ref = input.required<string>();
  /** The order's 綠界 data when the page already has it (then nothing is fetched); undefined = fetch it. */
  given = input<OrderLogistics | null | undefined>(undefined, { alias: 'logistics' });
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private destroyed = false;
  logistics = signal<OrderLogistics | null>(null);
  message = signal('');
  busy = signal(false);
  constructor() { inject(DestroyRef).onDestroy(() => (this.destroyed = true)); }

  private get id() { return /^[op][1-9]\d{0,9}$/.test(this.ref()) ? this.ref().slice(1) : null; }
  private get url() { return `${environment.apiUrl}/orders/${this.id}`; }

  async ngOnInit() {
    if (!this.id) return;
    const q = this.route.snapshot?.queryParamMap;
    const cvs = q?.get('cvs') ?? null, cvsError = q?.get('cvsError') === '1';
    if (cvs || cvsError) void this.router.navigate([], { queryParams: { cvs: null, cvsError: null }, queryParamsHandling: 'merge', replaceUrl: true });
    const given = this.given();
    if (given !== undefined) this.logistics.set(given);
    else try {
      const o = await firstValueFrom(this.http.get<Order>(this.url, { withCredentials: true }));
      if (this.destroyed) return;
      this.logistics.set(o.logistics ?? null);
    } catch { return; }
    const l = this.logistics();
    if (!l?.needsNewStore || l.requestedStore) return;
    if (cvsError) { this.message.set('門市選擇沒有完成，請再按一次「重新選擇門市」。'); return; }
    const store = decodePickedStore(cvs);
    if (store) await this.send(store);
  }

  pick(l: OrderLogistics) {
    if (!this.id || !STORE_SERVICES.includes(l.service as EcpayService)) return;
    const mobile = typeof matchMedia === 'function' && matchMedia('(max-width: 768px)').matches;
    this.leave(`${mapUrl(l.service as EcpayService, mobile)}&order=${this.ref()}`);
  }
  /** Leaves the site (a seam for tests). */
  leave(url: string) { location.assign(url); }

  private async send(store: { service: string; id: string; name: string; address: string }) {
    this.busy.set(true); this.message.set('');
    try {
      const r = await firstValueFrom(this.http.post<StoreChange>(`${this.url}/logistics/store`,
        { service: store.service, storeId: store.id, storeName: store.name, storeAddress: store.address }, { withCredentials: true }));
      this.logistics.set(r.logistics);
      // Still waiting: the notice above already says so.
      this.message.set(r.changed ? `取件門市已改為 ${store.name}。` : '');
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '更換門市失敗，請稍後再試或聯絡客服。');
    } finally { this.busy.set(false); }
  }
}
