import { TestBed } from '@angular/core/testing';
import { dialogs } from '../../shared/dialog';
import { ProductLayoutEditor } from './product-layout-editor';
import { ProductTemplates } from '../../services/product-templates';
import { of, throwError } from 'rxjs';
import {
  legacyProductLayout,
  newProductLayout,
  parseProductLayout,
} from '../../shared/product-content';

describe('flexible product presentation', () => {
  it('distinguishes unloaded, empty, unavailable environment and API read failures', () => {
    TestBed.configureTestingModule({imports:[ProductLayoutEditor]});
    const f = TestBed.createComponent(ProductLayoutEditor), c = f.componentInstance, api = TestBed.inject(ProductTemplates);
    f.componentRef.setInput('value', newProductLayout());
    f.componentRef.setInput('area', 'basic');
    expect(c.templatePrompt()).toBe('範本尚未載入');
    f.detectChanges();
    expect(c.templatePrompt()).toBe('尚未建立範本');
    const list = vi.spyOn(api, 'list').mockReturnValue(throwError(() => ({status:503,error:{message:'範本儲存尚未完成資料庫準備'}})));
    c.loadTemplates(); f.detectChanges();
    expect(c.templateNotEnabled()).toBe(true);
    expect(c.templatePrompt()).toBe('目前環境尚未開放範本');
    expect(c.error()).toBe('');
    expect(f.nativeElement.querySelector('.template-error')).toBeNull();
    expect(f.nativeElement.querySelector('[role="status"]').textContent).toContain('仍可自行編排並儲存商品');
    c.templateName = 'Test'; c.saveTemplate(); expect(api.save).not.toHaveBeenCalled();
    list.mockReturnValue(throwError(() => ({status:503,error:{message:'Service temporarily unavailable'}})));
    c.loadTemplates(); f.detectChanges();
    expect(c.templateNotEnabled()).toBe(false);
    expect(c.templatePrompt()).toBe('範本 API 讀取失敗');
    expect(c.error()).toContain('仍可自行編排並儲存商品');
    list.mockReturnValue(of({items:[]}));
    c.loadTemplates();
    expect(c.templatePrompt()).toBe('尚未建立範本');
    expect(c.error()).toBe('');
  });
  it('only saves after explicit choice and defaults to layout without product-specific text', () => {
    TestBed.configureTestingModule({ imports: [ProductLayoutEditor] });
    const f = TestBed.createComponent(ProductLayoutEditor),
      c = f.componentInstance,
      api = TestBed.inject(ProductTemplates);
    const layout = newProductLayout();
    layout.sections[0].body = '個別商品文字';
    layout.attributes = [{ label: '容量', value: '50ml' }];
    f.componentRef.setInput('value', layout);
    f.detectChanges();
    expect(api.save).not.toHaveBeenCalled();
    vi.mocked(api.save).mockReturnValue(of({ id: '1', name: '我的系列', layout }));
    c.templateName = '我的系列';
    c.saveTemplate();
    const saved = vi.mocked(api.save).mock.calls[0][1];
    expect(saved.sections[0].body).toBe('');
    expect(saved.attributes[0].value).toBe('');
    expect(c.selection).toBe('1');
    expect(layout.sections[0].body).toBe('個別商品文字');
    c.includeText = true;
    c.templateName = '含文字系列';
    c.saveTemplate();
    expect(vi.mocked(api.save).mock.calls[1][1].sections[0].body).toBe('個別商品文字');
  });
  it('does not report success or retry when template storage fails', () => {
    TestBed.configureTestingModule({ imports: [ProductLayoutEditor] });
    const f = TestBed.createComponent(ProductLayoutEditor),
      c = f.componentInstance,
      api = TestBed.inject(ProductTemplates);
    f.componentRef.setInput('value', newProductLayout());
    f.detectChanges();
    vi.mocked(api.save).mockReturnValue(throwError(() => ({ status: 0 })));
    c.templateName = '未確認';
    c.saveTemplate();
    c.saveTemplate();
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(c.message()).toBe('');
    expect(c.error()).toContain('結果不明');
  });
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProductTemplates,
          useValue: { list: () => of({ items: [] }), save: vi.fn(), remove: vi.fn() },
        },
      ],
    }),
  );
  it('keeps legacy content intact and rejects unsupported/oversized structures', () => {
    const old = legacyProductLayout({
      specification: '容量 50ml',
      storage: '陰涼處',
      usage: '早晚使用',
      notice: '合成資訊',
    });
    expect(old.sections.map((r) => r.body)).toEqual([
      '容量 50ml',
      '陰涼處',
      '早晚使用',
      '合成資訊',
    ]);
    expect(parseProductLayout(JSON.stringify(old))).toEqual(old);
    expect(parseProductLayout({ ...old, version: 2 })).toBeNull();
    expect(parseProductLayout({ ...old, sections: [{ title: '', body: 'text' }] })).toBeNull();
  });
  it('applies gift/service/food templates without replacing filled content or changing commerce fields', () => {
    TestBed.configureTestingModule({ imports: [ProductLayoutEditor] });
    const f = TestBed.createComponent(ProductLayoutEditor),
      c = f.componentInstance;
    let current = legacyProductLayout({ specification: '原有規格' });
    f.componentRef.setInput('value', current);
    c.valueChange.subscribe((v) => {
      current = v;
      f.componentRef.setInput('value', v);
    });
    f.detectChanges();
    c.selection = 'gift';
    c.templates.set([
      {
        id: 'gift',
        name: '自訂禮盒',
        layout: { ...newProductLayout(), sections: [{ title: '禮盒介紹', body: '' }] },
      },
      {
        id: 'treatment',
        name: '自訂療程',
        layout: { ...newProductLayout(), sections: [{ title: '預約說明', body: '' }] },
      },
      {
        id: 'supplement',
        name: '自訂食品',
        layout: { ...newProductLayout(), sections: [{ title: '營養標示', body: '' }] },
      },
    ]);
    c.applyTemplate();
    expect(current.sections.some((r) => r.body === '原有規格')).toBe(true);
    expect(current.sections.some((r) => r.title === '禮盒介紹')).toBe(true);
    c.selection = 'treatment';
    c.applyTemplate();
    expect(current.sections.some((r) => r.title === '預約說明')).toBe(true);
    c.selection = 'supplement';
    c.applyTemplate();
    expect(current.sections.some((r) => r.title === '營養標示')).toBe(true);
    expect((current as any).price).toBeUndefined();
    expect((current as any).stock).toBeUndefined();
  });
  it('reorders custom fields and confirms removal of nonempty text', async () => {
    TestBed.configureTestingModule({ imports: [ProductLayoutEditor] });
    const f = TestBed.createComponent(ProductLayoutEditor),
      c = f.componentInstance;
    let current = newProductLayout();
    current.sections[0].body = 'must preserve';
    f.componentRef.setInput('value', current);
    c.valueChange.subscribe((v) => {
      current = v;
      f.componentRef.setInput('value', v);
    });
    f.detectChanges();
    c.move('sections', 0, 1);
    expect(current.sections[1].body).toBe('must preserve');
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    await c.remove('sections', 1);
    expect(current.sections.length).toBe(3);
    confirm.mockResolvedValue(true);
    await c.remove('sections', 1);
    expect(current.sections.length).toBe(2);
    confirm.mockRestore();
  });
});
