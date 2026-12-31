import { TestBed } from '@angular/core/testing';
import { ProductContent, cleanLayout, layoutFromTemplate, skinTypeFromResult, templateFor, textParts } from './product-content-v2';

describe('product page content (v2)', () => {
  it('templates follow the product type and empty rows/blocks are not saved', () => {
    expect(templateFor('food')).toBe('food');
    expect(templateFor('beauty', 'mall')).toBe('mall');
    const l = layoutFromTemplate('beauty');
    expect(l.sections.map((s) => s.title)).toEqual(['產品特色', '產品規格', '保存方式', '使用說明', '注意事項']);
    expect(cleanLayout(l)).toEqual({ version: 2, attributes: [], sections: [{ title: '產品特色', kind: 'gallery' }] });
    l.attributes[0].value = '乾性、敏弱';
    (l.sections[3] as { body: string }).body = '早晚使用';
    expect(cleanLayout(l)!.sections.map((s) => s.title)).toEqual(['產品特色', '使用說明']);
    expect(cleanLayout(layoutFromTemplate('blank'))).toBeNull();
  });

  it('renders tabs, switches content, and hides the image tab when there are no images', () => {
    const f = TestBed.createComponent(ProductContent);
    f.componentRef.setInput('layout', { version: 2, attributes: [{ label: '容量', value: '30ml' }],
      sections: [{ title: '產品特色', kind: 'gallery' }, { title: '使用說明', kind: 'text', body: '早晚使用' }] });
    f.componentRef.setInput('images', ['/a.jpg']);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(Array.from(el.querySelectorAll('[role=tab]')).map((b) => b.textContent!.trim())).toEqual(['產品特色', '使用說明']);
    expect(el.querySelector('.content-panel img')).toBeTruthy();
    // The end of a block leads to the next one; the last block has no such link.
    expect(el.querySelector('.next-tab')!.textContent).toContain('使用說明');
    (el.querySelector('.next-tab') as HTMLButtonElement).click();
    f.detectChanges();
    expect(el.querySelector('.content-panel')!.textContent).toContain('早晚使用');
    expect(el.querySelectorAll('[role=tab]')[1].getAttribute('aria-selected')).toBe('true');
    expect(el.querySelector('.next-tab')).toBeNull();
    (el.querySelectorAll('[role=tab]')[0] as HTMLButtonElement).click();
    f.detectChanges();
    expect(el.querySelector('.content-panel img')).toBeTruthy();
    expect(el.textContent).toContain('30ml');
    f.componentRef.setInput('images', []);
    f.detectChanges();
    expect(el.querySelectorAll('[role=tab]').length).toBe(1);
  });

  it('without a layout shows the plain description and images', () => {
    const f = TestBed.createComponent(ProductContent);
    f.componentRef.setInput('description', '溫和保濕');
    f.componentRef.setInput('images', ['/a.jpg']);
    f.detectChanges();
    expect(f.nativeElement.querySelector('[role=tab]')).toBeNull();
    expect(f.nativeElement.textContent).toContain('溫和保濕');
  });
  it('keeps the home-page and skin-type flags, maps skin test results, and shows 適合膚質 on the page', () => {
    expect(cleanLayout({ version: 2, attributes: [], sections: [], featured: true, skinTypes: ['sensitive', 'dry'] }))
      .toEqual({ version: 2, attributes: [], sections: [], featured: true, skinTypes: ['dry', 'sensitive'] });
    expect(cleanLayout({ version: 2, attributes: [], sections: [], featured: false, skinTypes: [] })).toBeNull();
    expect(skinTypeFromResult('乾性型肌膚')).toBe('dry');
    expect(skinTypeFromResult('敏弱型肌膚')).toBe('sensitive');
    expect(skinTypeFromResult('混合型肌膚')).toBe('combination');
    expect(skinTypeFromResult('其他')).toBeNull();
    const f = TestBed.createComponent(ProductContent);
    f.componentRef.setInput('layout', { version: 2, attributes: [{ label: '適合膚質', value: '舊的文字' }, { label: '容量', value: '30ml' }], sections: [], skinTypes: ['dry', 'oily'] });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.attributes').textContent).toContain('適合膚質乾性、油性');
    expect(f.nativeElement.querySelector('.attributes').textContent).not.toContain('舊的文字');
  });

  it('shows the 營養標示 text as a table and leaves other text as it is', () => {
    const body = '【 內容物 】\n土鳳梨餡、無鹽奶油。\n\n【 營養標示 】\n每一份量 50 公克，本包裝含 1 份。\n營養項目 每份 (50g)  每100公克\n熱量 196.2 大卡 392.4大卡\n脂肪 8.8公克 17.6公克\n飽和脂肪 5.6公克 11.2公克\n　自訂子項 1公克 2公克\n鈉 23.0毫克 46.0毫克\n\n以上數值僅供參考';
    const parts = textParts(body);
    expect(parts.map((p) => p.kind)).toEqual(['text', 'nutrition', 'text']);
    expect(parts[0]).toEqual({ kind: 'text', text: '【 內容物 】\n土鳳梨餡、無鹽奶油。' });
    const t = (parts[1] as Extract<(typeof parts)[number], { kind: 'nutrition' }>).table;
    expect(t.serving).toEqual(['每一份量 50 公克，本包裝含 1 份。']);
    expect(t.heads).toEqual(['每份(50g)', '每100公克']);
    expect(t.rows.map((r) => [r.name, r.values, r.sub])).toEqual([
      ['熱量', ['196.2 大卡', '392.4大卡'], false], ['脂肪', ['8.8公克', '17.6公克'], false], ['飽和脂肪', ['5.6公克', '11.2公克'], true],
      ['自訂子項', ['1公克', '2公克'], true], ['鈉', ['23.0毫克', '46.0毫克'], false]]);
    // Text without such rows stays one plain block.
    expect(textParts('營養項目 每份\n請見包裝')).toEqual([{ kind: 'text', text: '營養項目 每份\n請見包裝' }]);

    const f = TestBed.createComponent(ProductContent);
    f.componentRef.setInput('layout', { version: 2, attributes: [], sections: [{ title: '成分與營養標示', kind: 'text', body }] });
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelectorAll('table.nutrition tbody tr').length).toBe(5);
    expect(el.querySelector('table.nutrition tr.sub th')!.textContent).toBe('飽和脂肪');
    expect(el.querySelectorAll('.content-panel p.text').length).toBe(2);
  });
});
