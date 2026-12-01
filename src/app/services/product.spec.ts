import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';

import { ProductService } from './product';

describe('ProductService', () => {
  let service: ProductService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],});
    service = TestBed.inject(ProductService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
  it('keeps visible SKU search separate from internal ID lookup', () => {
    const http = TestBed.inject(HttpTestingController);
    service.getAdminProducts(1, 10, '', '', '', '', '', '', '#123').subscribe();
    const sku = http.expectOne(r => r.url.includes('/admin/products'));
    expect(sku.request.url).toContain('product_code=%23123');
    expect(sku.request.url).not.toContain('product_id=');
    sku.flush({data: []});
    service.getAdminProducts(1, 10, '', '', '', '', '#123').subscribe();
    const internal = http.expectOne(r => r.url.includes('/admin/products'));
    expect(internal.request.url).toContain('product_id=123');
    internal.flush({data: []});
    http.verify();
  });
  it('never sends demo business filters to the unprovisioned official admin API',()=>{
    service.getAdminProducts(1,10,'','','','','','food').subscribe();const req=TestBed.inject(HttpTestingController).expectOne(r=>r.url.includes('/admin/products'));
    expect(req.request.url).not.toContain('division=');req.flush({data:[],total:0,totalPages:0});
  });
});
