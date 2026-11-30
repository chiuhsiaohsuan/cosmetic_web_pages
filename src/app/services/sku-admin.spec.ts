import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SkuAdminApi } from './sku-admin';
import { environment } from '../../enviroments/enviroment';

describe('SkuAdminApi', () => {
  let api: SkuAdminApi;
  let http: HttpTestingController;
  const base = `${environment.apiUrl}/v2/admin/catalog`;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(SkuAdminApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('keeps BIGINT family and SKU IDs as exact strings in request paths', () => {
    const familyId = '9007199254740993';
    api.family(familyId).subscribe();
    const request = http.expectOne(`${base}/families/${familyId}`);
    expect(request.request.withCredentials).toBe(true);
    request.flush({ familyId, skus: [] });
  });

  it('sends exact decimal strings and expected versions for SKU updates', () => {
    api.patchSku('9007199254740993', '2147483000', {
      code: 'SKU-30',
      label: '30ml',
      options: { schemaVersion: 1, capacity: { value: '30', unit: 'ml' } },
      regularPrice: '12.50',
      memberPrice: '10.25',
      status: 'inactive',
      imageAssetId: null,
      expectedFamilyVersion: '7',
      expectedSkuVersion: '3',
    }).subscribe();
    const request = http.expectOne(`${base}/families/9007199254740993/skus/2147483000`);
    expect(request.request.body.regularPrice).toBe('12.50');
    expect(request.request.body.memberPrice).toBe('10.25');
    expect(request.request.body.expectedFamilyVersion).toBe('7');
    expect(request.request.body.expectedSkuVersion).toBe('3');
    expect(request.request.headers.has('Idempotency-Key')).toBe(true);
    request.flush({ familyId: '9007199254740993', version: '8', skus: [] });
  });

  it('keeps taxonomy IDs and optimistic versions as strings', () => {
    api.createCategory({ divisionId: '9007199254740993', groupId: '9007199254740994', name: 'Category', slug: 'category', sortOrder: 0, isActive: false, showInNav: false }).subscribe();
    const request = http.expectOne(`${base}/taxonomy/categories`);
    expect(request.request.body.divisionId).toBe('9007199254740993');
    expect(request.request.body.groupId).toBe('9007199254740994');
    request.flush({ id: '9007199254740995', version: '1' });
  });
});
