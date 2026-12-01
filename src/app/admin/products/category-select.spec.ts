import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { CategorySelect } from './category-select';
import { CategoryService, ProductCategory } from '../../services/category';
describe('CategorySelect', () => {
  it('shows parent / child names and blocks moving into a disabled parent while retaining the original',()=>{
    TestBed.configureTestingModule({imports:[CategorySelect],providers:[provideRouter([]),{provide:CategoryService,useValue:{adminList:()=>of([
      {id:1,name:'Care',slug:'care',group_id:1,group_name:'Products',group_is_active:false,is_active:true,sort_order:0,show_in_nav:true},
      {id:2,name:'Gift sets',slug:'sets',group_id:2,group_name:'Gifts',group_is_active:true,is_active:true,sort_order:1,show_in_nav:true},
    ])}}]});
    const fixture=TestBed.createComponent(CategorySelect);fixture.detectChanges();
    expect(fixture.componentInstance.options().map(c=>c.id)).toEqual([2]);
    expect(fixture.nativeElement.textContent).toContain('Gifts / Gift sets');
    fixture.componentRef.setInput('retainedId',1);fixture.componentInstance.writeValue('1');fixture.detectChanges();
    expect(fixture.componentInstance.retainedInactive()).toBe(true);
    expect(fixture.nativeElement.querySelector('select').value).toBe('1');
    const changed=vi.fn();fixture.componentInstance.registerOnChange(changed);fixture.componentInstance.select('2');
    expect(changed).toHaveBeenCalledWith('2');
  });
  it('shows failure and allows retry without silently selecting or creating a default category', () => {
    const adminList = vi
      .fn()
      .mockReturnValueOnce(throwError(() => new Error('offline')))
      .mockReturnValue(of([]));
    TestBed.configureTestingModule({
      imports: [CategorySelect],
      providers: [provideRouter([]), { provide: CategoryService, useValue: { adminList } }],
    });
    const fixture = TestBed.createComponent(CategorySelect);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]')).toBeTruthy();
    fixture.nativeElement.querySelector('button').click();
    fixture.detectChanges();
    expect(adminList).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.textContent).toContain('目前沒有可用分類');
    expect(fixture.componentInstance.value()).toBe('');
    expect(fixture.nativeElement.querySelectorAll('option').length).toBe(1);
  });
  it('retains an inactive original value when options arrive after writeValue', async () => {
    const rows = new Subject<ProductCategory[]>();
    TestBed.configureTestingModule({
      imports: [CategorySelect],
      providers: [
        provideRouter([]),
        { provide: CategoryService, useValue: { adminList: () => rows } },
      ],
    });
    const fixture = TestBed.createComponent(CategorySelect);
    fixture.componentRef.setInput('retainedId', 3);
    fixture.componentInstance.writeValue('3');
    fixture.detectChanges();
    rows.next([
      { id: 3, name: 'Old', slug: 'old', sort_order: 0, is_active: false, show_in_nav: false },
      { id: 4, name: 'Active', slug: 'active', sort_order: 1, is_active: true, show_in_nav: true },
    ]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('select').value).toBe('3');
    expect(fixture.componentInstance.retainedInactive()).toBe(true);
    fixture.componentRef.setInput('retainedId', null);
    fixture.componentInstance.writeValue('');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('option').length).toBe(2);
    expect(fixture.nativeElement.querySelector('select').value).toBe('');
  });
});
