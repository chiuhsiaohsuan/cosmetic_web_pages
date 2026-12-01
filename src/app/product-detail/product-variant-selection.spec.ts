import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { ProductDetail } from './product-detail';
describe('capacity detail request isolation',()=>{
 it('cancels the prior capacity request and keeps the selected SKU price and stock together',()=>{
  const params=new BehaviorSubject({id:'1'});
  TestBed.configureTestingModule({imports:[ProductDetail],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:ActivatedRoute,useValue:{params}}]});
  const fixture=TestBed.createComponent(ProductDetail),component=fixture.componentInstance,http=TestBed.inject(HttpTestingController);
  fixture.detectChanges();const old=http.expectOne(r=>r.url.endsWith('/products/1'));
  params.next({id:'2'});expect(old.cancelled).toBe(true);expect(component.product()).toBe(null);
  http.expectOne(r=>r.url.endsWith('/products/2')).flush({id:2,name:'精華',variant_group:'S',variant_label:'200ml',category_id:1,stock:2,price:500,member_price:450});
  http.expectOne(r=>r.url.endsWith('/products/2/detail-images')).flush([]);
  http.expectOne(r=>r.url.endsWith('/products')).flush([{id:2,variant_group:'S',variant_label:'200ml',category_id:1,stock:2}]);
  expect(component.product()).toMatchObject({id:2,price:500,stock:2});expect(component.variants().map(p=>p.id)).toEqual([2]);
  component.increase();component.increase();expect(component.quantity()).toBe(2);
  params.next({id:'3'});expect(component.quantity()).toBe(1);expect(component.variants()).toEqual([]);expect(component.product()).toBe(null);
  fixture.destroy();
 });
});
