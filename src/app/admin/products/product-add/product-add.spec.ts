import { provideHttpClient } from '@angular/common/http';
import { dialogs } from '../../../shared/dialog';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ProductAdd } from './product-add';
import { By } from '@angular/platform-browser';
import { ProductLayoutEditor } from '../product-layout-editor';
import { ProductTemplates } from '../../../services/product-templates';
import { ProductService } from '../../../services/product';
import { Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { BUSINESS_DEMO } from '../../../shared/business-divisions';
import { SKU_DEMO_PORT } from '../../../shared/sku-demo-port';

describe('ProductAdd', () => {
  let component: ProductAdd;
  let fixture: ComponentFixture<ProductAdd>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [ProductAdd],
    }).compileComponents();

    fixture = TestBed.createComponent(ProductAdd);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('derives step status from validation rather than visits and excludes unavailable division', () => {
    expect(component.steps.map((_, i) => component.stepStatus(i))).toEqual(['未完成', '未完成', '未完成', '選填']);
    for (const i of [1, 2, 3, 0]) component.goStep(i);
    expect(component.stepStatus(0)).toBe('未完成');
    component.productForm.patchValue({name: 'Test', category_id: '1', product_code: 'TEST', price: 50, member_price: 0});
    expect(component.stepStatus(0)).toBe('已完成');
    expect(component.productForm.value.division_slug).toBe('');
    expect(component.stepStatus(2)).toBe('已完成');
    component.productForm.patchValue({member_price: 60});
    component.productForm.controls.member_price.markAsTouched();
    expect(component.stepStatus(2)).toBe('有錯誤');
    component.productForm.patchValue({member_price: null});
    expect(component.stepStatus(2)).toBe('已完成');
    component.attempted.set(true);
    expect(component.stepStatus(1)).toBe('有錯誤');
    expect(component.stepStatus(3)).toBe('選填');
    component.contentLayout.set({...component.contentLayout(), sections: [{title: '介紹', body: '內容'}]});
    expect(component.stepStatus(3)).toBe('已完成');
    component.contentLayout.set({...component.contentLayout(), sections: [{title: '', body: '內容'}]});
    expect(component.stepStatus(3)).toBe('有錯誤');
  });

  it.each([
    {status:503, error:{message:'範本儲存尚未完成資料庫準備'}},
    {status:500, error:{message:'Temporary failure'}},
  ])('template unavailability never blocks the normal product save: $status', error => {
    vi.spyOn(TestBed.inject(ProductTemplates), 'list').mockReturnValue(throwError(() => error));
    const editor = fixture.debugElement.query(By.directive(ProductLayoutEditor)).componentInstance as ProductLayoutEditor;
    editor.loadTemplates();
    component.productForm.patchValue({name:'Test', category_id:'1', product_code:'TEST', price:50, member_price:null});
    component.mainImage = new File(['synthetic'], 'main.png', {type:'image/png'});
    const save = vi.spyOn(TestBed.inject(ProductService), 'addProduct').mockReturnValue(of({id:123}));
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component.addProduct();
    expect(save).toHaveBeenCalledTimes(1);
    expect(component.stepStatus(3)).toBe('選填');
  });

  it('switches all four panels without recreating editors or losing pending data', async () => {
    const editor = fixture.nativeElement.querySelector('app-product-layout-editor');
    const file = new File(['synthetic'], 'main.png', { type: 'image/png' });
    component.mainImage = file;
    component.productForm.patchValue({name: 'Unsaved', category_id: '1', price: 50, member_price: 0});
    component.contentLayout.set({ ...component.contentLayout(), sections: [{title: '保留', body: '文字'}] });
    for (const step of [3, 1, 2, 0]) {
      component.goStep(step);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelectorAll('.step-panel:not([hidden])').length).toBe(1);
      expect(fixture.nativeElement.querySelector('app-product-layout-editor')).toBe(editor);
    }
    expect(component.mainImage).toBe(file);
    expect(component.productForm.value).toMatchObject({name: 'Unsaved', price: 50, member_price: 0});
    expect(component.contentLayout().sections[0].body).toBe('文字');
  });

  it('locates errors across basic, image, SKU and optional content steps', () => {
    component.goStep(3); component.addProduct(); expect(component.currentStep()).toBe(0);
    component.productForm.patchValue({name: 'Test', category_id: '1'});
    component.addProduct(); expect(component.currentStep()).toBe(1);
    component.mainImage = new File(['synthetic'], 'main.png', {type: 'image/png'});
    component.addProduct(); expect(component.currentStep()).toBe(2);
    component.productForm.patchValue({product_code: 'TEST'});
    component.contentLayout.set({...component.contentLayout(), sections: [{title: '', body: 'text'}]});
    component.addProduct(); expect(component.currentStep()).toBe(3);
  });

  it('protects route and browser exits but permits internal step navigation', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    component.dirty.set(true);
    component.goStep(2); expect(confirm).not.toHaveBeenCalled();
    expect(await component.canDeactivate()).toBe(false);
    const event = new Event('beforeunload', {cancelable: true}) as BeforeUnloadEvent;
    component.beforeUnload(event); expect(event.defaultPrevented).toBe(true);
  });

  afterEach(() => vi.restoreAllMocks());

  it('retries failed detail images on the same product without creating another row', () => {
    const service = TestBed.inject(ProductService);
    vi.spyOn(dialogs, 'alert').mockResolvedValue();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const create = vi.spyOn(service, 'addProduct').mockReturnValue(of({ id: 123 }));
    const update = vi.spyOn(service, 'updateProduct').mockReturnValue(of({}));
    const upload = vi
      .spyOn(service, 'uploadDetailImages')
      .mockReturnValueOnce(throwError(() => ({ error: { message: 'upload failed' } })))
      .mockReturnValueOnce(of({}));
    component.productForm.patchValue({
      product_code: 'LOCAL-1',
      name: 'Local',
      category_id: '1',
      price: 50,
      member_price: 40,
      stock: 1,
    });
    component.mainImage = new File(['synthetic'], 'main.png', { type: 'image/png' });
    component.detailImages = [new File(['synthetic'], 'local.png', { type: 'image/png' })];
    component.addProduct();
    expect(component.createdProductId()).toBe(123);
    expect(component.submitting()).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    component.addProduct();
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(upload).toHaveBeenNthCalledWith(2, 123, component.detailImages);
    expect(navigate).toHaveBeenCalledWith(['/admin/products']);
  });

  it('keeps the submit guard active until image upload finishes', () => {
    const service = TestBed.inject(ProductService),
      pending = new Subject<object>();
    vi.spyOn(dialogs, 'alert').mockResolvedValue();
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const create = vi.spyOn(service, 'addProduct').mockReturnValue(of({ id: 124 }));
    component.productForm.patchValue({
      product_code: 'LOCAL-2',
      name: 'Local',
      category_id: '1',
      member_price: 0,
    });
    vi.spyOn(service, 'uploadDetailImages').mockReturnValue(pending);
    component.detailImages = [new File(['synthetic'], 'local.png', { type: 'image/png' })];
    component.mainImage = new File(['synthetic'], 'main.png', { type: 'image/png' });
    component.addProduct();
    component.addProduct();
    expect(create).toHaveBeenCalledTimes(1);
    expect(component.submitting()).toBe(true);
    pending.next({});
    pending.complete();
    expect(component.submitting()).toBe(false);
  });
  it('defaults to one SKU and hidden fourth step with no mode tabs',()=>{expect(component.rows().length).toBe(1);expect(fixture.nativeElement.querySelector('.advanced').hidden).toBe(true);expect(fixture.nativeElement.querySelector('[aria-label="商品設定模式"]')).toBe(null);});
  it('production never adds Demo SKUs or calls a Demo port',()=>{component.addSku();component.saveDemo();expect(component.rows().length).toBe(1);expect(component.demoProductId()).toBe(null);});
  it('blank member price inherits regular while explicit zero is retained',()=>{const api=TestBed.inject(ProductService);const add=vi.spyOn(api,'addProduct').mockReturnValue(throwError(()=>({error:{message:'test'}})));component.productForm.patchValue({product_code:'PRICE-1',name:'Test',category_id:'1',price:50,member_price:null});component.mainImage=new File(['x'],'main.png',{type:'image/png'});component.addProduct();expect(add.mock.calls[0][0].get('member_price')).toBe('50');component.productForm.patchValue({member_price:0});component.addProduct();expect(add.mock.calls[1][0].get('member_price')).toBe('0');});
  it('errors are inline and invalid or missing image never posts',()=>{const add=vi.spyOn(TestBed.inject(ProductService),'addProduct');component.addProduct();expect(component.contentError()).toContain('必填');component.productForm.patchValue({name:'Test',product_code:'TEST',category_id:'1',price:10,member_price:11});component.addProduct();expect(component.rowError(component.productForm,'member_price')).toContain('不可高於');component.productForm.patchValue({member_price:null});component.addProduct();expect(component.contentError()).toContain('主圖');expect(add).not.toHaveBeenCalled();});
  it('cancel honours unsaved confirmation without deleting assets',async()=>{const nav=vi.spyOn(TestBed.inject(Router),'navigate').mockResolvedValue(true),confirm=vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);component.dirty.set(true);await component.cancel();expect(nav).not.toHaveBeenCalled();confirm.mockResolvedValue(true);await component.cancel();expect(nav).toHaveBeenCalledWith(['/admin/products']);});
});

describe('Unified product add isolated Demo',()=>{
 let c:ProductAdd;let f:ComponentFixture<ProductAdd>;const port={categories:(d:string)=>[{id:d==='beauty'?1:2,name:'合成分類'}],save:vi.fn((_draft:any)=>9901),load:vi.fn(),scenario:vi.fn()};
 beforeEach(async()=>{port.save.mockClear();await TestBed.configureTestingModule({imports:[ProductAdd],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:BUSINESS_DEMO,useValue:true},{provide:SKU_DEMO_PORT,useValue:port}]}).compileComponents();f=TestBed.createComponent(ProductAdd);c=f.componentInstance;await f.whenStable();c.productForm.patchValue({name:'合成精華',category_id:'1',product_code:'DEMO-30',variant_label:'30ml',price:100,member_price:null});});
 afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
 it('adds card SKUs, preserves distinct prices and never calls legacy API',()=>{const legacy=vi.spyOn(TestBed.inject(ProductService),'addProduct');c.addSku();c.rows()[1].patchValue({product_code:'DEMO-200',variant_label:'200ml',price:400,member_price:0});c.saveDemo();expect(port.save).toHaveBeenCalledTimes(1);expect(port.save.mock.calls[0][0].skus.map((s:any)=>s.memberPrice)).toEqual([100,0]);c.addProduct();expect(legacy).not.toHaveBeenCalled();});
 it('duplicate codes and normalized labels prevent preview',()=>{c.addSku();c.rows()[1].patchValue({product_code:'demo-30',variant_label:' 30ml '});c.saveDemo();expect(port.save).not.toHaveBeenCalled();expect(c.rowError(c.rows()[1],'product_code')).toContain('重複');expect(c.rowError(c.rows()[1],'variant_label')).toContain('重複');});
 it('changes division, clears incompatible category and reports why',()=>{c.changeDivision('food');expect(c.productForm.value.category_id).toBe('');expect(c.categoryMessage()).toContain('清除');expect(c.productForm.value.division_slug).toBe('food');});
 it('removes unsaved rows and keeps at least one SKU',()=>{c.addSku();const row=c.rows()[1];c.removeSku(row);expect(c.rows().length).toBe(1);c.removeSku(c.rows()[0]);expect(c.rows().length).toBe(1);});
 it('SKU pictures are independent and can revert to shared image',async()=>{const OriginalURL=URL;vi.stubGlobal('URL',class extends OriginalURL{static override createObjectURL=vi.fn(()=> 'blob:synthetic');static override revokeObjectURL=vi.fn();});c.addSku();const file=new File(['synthetic'],'sku.png',{type:'image/png'});await c.onSkuImage({target:{files:[file]}} as unknown as Event,c.rows()[1]);expect(c.rowImages.has(c.rows()[0])).toBe(false);expect(c.rowImages.has(c.rows()[1])).toBe(true);c.useCommon(c.rows()[1]);expect(c.rowImages.size).toBe(0);expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic');});
 it('invalid upload rejected without replacing existing preview',async()=>{await c.onMainImageSelected({target:{files:[new File(['<svg/>'],'bad.svg',{type:'image/svg+xml'})]}});expect(c.mainImage).toBe(null);expect(c.contentError()).toContain('PNG');});
});
