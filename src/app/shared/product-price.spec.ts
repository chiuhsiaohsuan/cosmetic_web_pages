import {TestBed} from '@angular/core/testing';
import {ProductPrice} from './product-price';
import {catalogPrice} from './catalog-price';
describe('compact catalog price presentation',()=>{
  function render(price:number,member_price:any){TestBed.configureTestingModule({imports:[ProductPrice]});const f=TestBed.createComponent(ProductPrice);f.componentRef.setInput('compact',true);f.componentRef.setInput('product',{price,member_price});f.detectChanges();return f.nativeElement as HTMLElement;}
  it('shows the original amount without its long label and highlights an explicitly lower member price',()=>{
    const node=render(10000,9000);expect(node.textContent).not.toContain('一般售價');expect(node.querySelector('.retail')?.textContent).toContain('NT$ 10,000');expect(node.querySelector('strong')?.textContent).toContain('會員價 NT$ 9,000');expect(node.querySelector('.retail')?.getAttribute('aria-label')).toContain('一般價格');
  });
  for(const member of [null,undefined,'',10000,12000,-1,'bad'])it(`does not invent a discount for ${String(member)}`,()=>{const node=render(10000,member);expect(node.querySelector('strong')).toBeNull();expect(node.querySelector('.retail')?.textContent).toContain('10,000');});
  it('preserves an explicit zero member price according to the existing contract',()=>{expect(render(100,0).querySelector('strong')?.textContent).toContain('會員價 NT$ 0');});
  it('does not advertise a price based on an unavailable capacity',()=>{TestBed.configureTestingModule({imports:[ProductPrice]});const f=TestBed.createComponent(ProductPrice);f.componentRef.setInput('catalogMode',true);f.componentRef.setInput('summary',catalogPrice([{id:1,price:100,member_price:90,stock:0}])!.summary);f.detectChanges();expect(f.nativeElement.textContent).toContain('暫無可售規格');expect(f.nativeElement.textContent).not.toContain('NT$');});
  it('renders starting amounts without specification chatter',()=>{const node=render(1200,1080),fixture=TestBed.createComponent(ProductPrice);fixture.componentRef.setInput('compact',true);fixture.componentRef.setInput('summary',catalogPrice([{id:1,price:1200,member_price:1080,stock:1},{id:2,price:4800,member_price:4320,stock:1}])!.summary);fixture.detectChanges();expect(fixture.nativeElement.textContent).toContain('NT$ 1,200 起');expect(fixture.nativeElement.textContent).toContain('會員價 NT$ 1,080 起');expect(node.textContent).not.toContain('起');});
  it('omits insignificant zero decimals without hiding fractional cents',()=>{const node=render(1200.5,1080.25);expect(node.querySelector('.retail')?.textContent).toContain('NT$ 1,200.5');expect(node.querySelector('strong')?.textContent).toContain('會員價 NT$ 1,080.25');});
});
