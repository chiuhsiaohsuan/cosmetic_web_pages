import { TestBed } from '@angular/core/testing';
import { BUSINESS_DEMO, BUSINESS_DIVISIONS } from './business-divisions';
import { Product } from '../product/product';
import { provideRouter, ActivatedRoute } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
describe('business catalog is an explicit demo capability',()=>{
 it('is disabled by default, independently of URLs or storage',()=>{expect(TestBed.inject(BUSINESS_DEMO)).toBe(false);expect(BUSINESS_DIVISIONS.map(d=>d.slug)).toEqual(['beauty','food','agriculture']);});
 it('does not read, infer or display production products on the unprovisioned section',()=>{
  TestBed.configureTestingModule({imports:[Product],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:ActivatedRoute,useValue:{snapshot:{data:{businessCatalog:true,division:'food'}}}}]});
  const f=TestBed.createComponent(Product);f.detectChanges();expect(f.nativeElement.textContent).toContain('專區籌備中');expect(f.nativeElement.querySelector('.product-grid')).toBeNull();TestBed.inject(HttpTestingController).expectNone(r=>r.url.includes('/products'));f.destroy();
 });
});
