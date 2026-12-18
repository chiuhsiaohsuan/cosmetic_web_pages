import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Home } from './home';
import { Subject, of } from 'rxjs';
import { HomeBannerService, DEFAULT_HOME_BANNERS, HomeBanner } from '../services/home-banners';
import { ProductService } from '../services/product';
import { NewsService } from '../services/news';
import { CatalogApi } from '../catalog/catalog-api';

describe('Home', () => {
  let component: Home;
  let fixture: ComponentFixture<Home>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [Home],
    }).compileComponents();

    fixture = TestBed.createComponent(Home);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('managed homepage carousel', () => {
  function setup(remembered: {id:string;image:string;alt:string}[] | null = null) {
    const result=new Subject<{items:HomeBanner[]}>();
    TestBed.configureTestingModule({imports:[Home],providers:[provideRouter([]),
      {provide:ProductService,useValue:{getProducts:()=>of([])}},
      {provide:NewsService,useValue:{getNews:()=>of([])}},
      {provide:CatalogApi,useValue:{capabilities:()=>of({source:'legacy'}),list:()=>of({items:[]}),image:(v:string)=>v}},
      {provide:HomeBannerService,useValue:{publicList:()=>result,imageUrl:(image:string)=>image,remembered:()=>remembered,remember:()=>{}}},
    ]});
    const fixture=TestBed.createComponent(Home);fixture.detectChanges();return {fixture,component:fixture.componentInstance,result};
  }
  it('keeps the original five banners when the management API is unavailable', () => {
    const t=setup();t.result.error({status:503});t.fixture.detectChanges();
    expect(t.component.slides().length).toBe(5);expect(t.fixture.nativeElement.querySelectorAll('.carousel-slide').length).toBe(5);
  });
  it('replaces defaults with managed images and resets the selected slide', () => {
    const t=setup();t.component.goToSlide(4);t.result.next({items:[{...DEFAULT_HOME_BANNERS[0],id:'9',image:'managed.png',alt:'管理圖片'}]});t.fixture.detectChanges();
    expect(t.component.currentSlide()).toBe(0);expect(t.component.slides()[0].alt).toBe('管理圖片');expect(t.fixture.nativeElement.querySelectorAll('.carousel-dot').length).toBe(1);
  });
  it('a returning visitor sees last visit\'s banners at once; the same list from the server changes nothing', () => {
    const t=setup([{id:'9',image:'managed.png',alt:'管理圖片'}]);
    expect(t.component.slides().map(s=>s.src)).toEqual(['managed.png']);
    t.component.goToSlide(0);t.result.next({items:[{...DEFAULT_HOME_BANNERS[0],id:'9',image:'managed.png',alt:'管理圖片'}]});t.fixture.detectChanges();
    expect(t.component.slides().length).toBe(1);
  });
  it('hides the carousel when management intentionally unpublishes every banner', () => {
    const t=setup();t.result.next({items:[]});t.fixture.detectChanges();expect(t.fixture.nativeElement.querySelector('.hero-carousel')).toBeNull();
  });
});

describe('homepage sections', () => {
  function setup(source: 'v2'|'legacy', families: object[], news: object[] = []) {
    TestBed.configureTestingModule({imports:[Home],providers:[provideRouter([]),
      {provide:ProductService,useValue:{getProducts:()=>of([]),getImageUrl:(v:string)=>v}},
      {provide:NewsService,useValue:{getNews:()=>of(news)}},
      {provide:HomeBannerService,useValue:{publicList:()=>of({items:[]}),imageUrl:(v:string)=>v,remembered:()=>null,remember:()=>{}}},
      {provide:CatalogApi,useValue:{capabilities:()=>of({source}),list:()=>of({items:families}),image:(v:string)=>v??''}},
    ]});
    const fixture=TestBed.createComponent(Home);fixture.detectChanges();return fixture.nativeElement as HTMLElement;
  }
  it('hides empty product and news sections instead of showing blank headings', () => {
    const el=setup('v2',[]);
    expect(el.querySelector('.hot-products')).toBeNull();expect(el.querySelector('.news')).toBeNull();
  });
  it('shows new-catalogue products linking to their detail page', () => {
    const family={familyId:'7',name:'玫瑰精華',imageUrl:null,priceSummary:{kind:'unavailable',basisSkuId:null,paired:false,regular:null,member:null}};
    const el=setup('v2',[family]);
    expect(el.querySelector('.hot-products h2')?.textContent).toContain('熱門商品');
    expect(el.querySelector('.hot-products a')?.getAttribute('href')).toBe('/products/family/7');
  });
});
