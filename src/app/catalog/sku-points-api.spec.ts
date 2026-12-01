import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { SkuPointsApi } from './sku-points-api';
import { DemoSkuPoints } from '../../demo/sku-points-demo';
describe('D2-E read-only client and isolated Demo', () => {
  const addresses = [
    { id: 1, version: 1, recipientName: '合成會員', county: '臺北市', district: '中正區' },
  ];
  const body = (skuId = '1901') => ({
    skuId,
    quantity: 1,
    addressId: '1',
    addressVersion: '1',
    expectedOfferVersion: '1',
  });
  it('separate capacities have exact SKU and points while one family', () => {
    const d = new DemoSkuPoints();
    expect(d.list().items.length).toBe(1);
    expect(d.preview('1000', body(), addresses).pointsRequired).toBe(40);
    expect(d.preview('1000', body('1902'), addresses).pointsRequired).toBe(80);
  });
  it('replay does not consume points or stock again, and snapshot is immutable', () => {
    const d = new DemoSkuPoints(),
      b = body(),
      q = d.preview('1000', b, addresses),
      payload = { ...b, confirmationToken: q.confirmationToken! };
    const first = d.redeem('1000', payload, 'A-KEY', addresses);
    d.offers[0].name = 'changed';
    expect(d.redeem('1000', payload, 'a-key', addresses).replayed).toBe(true);
    expect(d.stock.get('1901')).toBe(7);
    expect(d.available('1000')).toBe(80);
    expect(first.result.snapshot.name).not.toBe('changed');
  });
  it('unknown cannot disclose success; only original owner lookup resolves it', () => {
    const d = new DemoSkuPoints();
    d.scenario = 'unknown';
    const b = body(),
      q = d.preview('1000', b, addresses),
      r = d.redeem('1000', { ...b, confirmationToken: q.confirmationToken! }, 'KEY', addresses);
    expect(r.unknown).toBe(true);
    expect(r.result).toBe(null);
    expect(d.lookup('1001', 'KEY').status).toBe('not_found');
    expect(d.lookup('1000', 'KEY').status).toBe('committed');
  });
  it('changed Offer invalidates original confirmation without consumption', () => {
    const d = new DemoSkuPoints(),
      b = body(),
      q = d.preview('1000', b, addresses);
    d.scenario = 'changed';
    expect(() =>
      d.redeem('1000', { ...b, confirmationToken: q.confirmationToken! }, 'KEY', addresses),
    ).toThrow();
    expect(d.stock.get('1901')).toBe(8);
    expect(d.orders.length).toBe(0);
  });
  it('insufficient, sold out, expired, paused scenarios have no confirmation', () => {
    for (const scenario of ['poor', 'stock', 'expired', 'paused']) {
      const d = new DemoSkuPoints();
      d.scenario = scenario;
      const q = d.preview('1000', body(), addresses);
      expect(q.blockers.length).toBeGreaterThan(0);
      expect(q.confirmationToken).toBe(null);
    }
  });
  it('address versions and account confirmation never cross users', () => {
    const d = new DemoSkuPoints();
    expect(() => d.preview('1000', { ...body(), addressVersion: '2' }, addresses)).toThrow();
    const b = body(),
      q = d.preview('1000', b, addresses);
    expect(() =>
      d.redeem('1001', { ...b, confirmationToken: q.confirmationToken! }, 'KEY', addresses),
    ).toThrow();
  });
  it('new instance resets all private synthetic transactions', () => {
    const d = new DemoSkuPoints(),
      b = body(),
      q = d.preview('1000', b, addresses);
    d.redeem('1000', { ...b, confirmationToken: q.confirmationToken! }, 'KEY', addresses);
    const next = new DemoSkuPoints();
    expect(next.orders.length).toBe(0);
    expect(next.available('1000')).toBe(120);
    expect(next.lookup('1000', 'KEY').retryAllowed).toBe(false);
  });
  it('unknown request survives page remount in owner-scoped Demo memory', () => {
    const d = new DemoSkuPoints();
    d.scenario = 'unknown';
    const b = body(),
      q = d.preview('1000', b, addresses);
    d.redeem('1000', { ...b, confirmationToken: q.confirmationToken! }, 'original-key', addresses);
    expect(d.pending.get('1000')?.key).toBe('original-key');
    expect(d.pending.has('1001')).toBe(false);
    d.lookup('1000', 'original-key');
    expect(d.pending.has('1000')).toBe(false);
  });
  it('per-person limits persist across Offer changes, independent of other members', () => {
    const d = new DemoSkuPoints();
    d.offers[0].memberLimitUnit = 'requests';
    d.offers[0].perMemberLimit = 1;
    const b = body(),
      q = d.preview('1000', b, addresses);
    d.redeem('1000', { ...b, confirmationToken: q.confirmationToken! }, 'limit-key', addresses);
    expect(d.preview('1000', b, addresses).blockers).toContain('超過每人兌換次數');
    expect(d.preview('1001', b, addresses).blockers).toEqual([]);
  });
  it('production service has no execution method, exact request DTO remains unchanged', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const api = TestBed.inject(SkuPointsApi),
      http = TestBed.inject(HttpTestingController);
    expect((api as any).redeem).toBeUndefined();
    api.preview(body()).subscribe();
    const r = http.expectOne((req) => req.url.endsWith('/v2/member/points/sku-quote'));
    expect(r.request.body).toEqual(body());
    r.flush({});
    http.verify();
  });
});
