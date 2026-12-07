import { fadingNotice } from '../admin-notice';
import { Component, input, output, signal, inject, OnInit } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { ProductLayout, parseProductLayout } from '../../shared/product-content';
import { ProductTemplates, ProductTemplate } from '../../services/product-templates';

@Component({
  selector: 'app-product-layout-editor',
  imports: [FormsModule],
  templateUrl: './product-layout-editor.html',
  styleUrl: './product-layout-editor.css',
})
export class ProductLayoutEditor implements OnInit {
  private readonly dialog = dialogs;
  private api = inject(ProductTemplates);
  value = input.required<ProductLayout>();
  area = input<'basic' | 'content'>('content');
  disabled = input(false);
  showErrors = input(false);
  valueChange = output<ProductLayout>();
  templates = signal<ProductTemplate[]>([]);
  templatesLoaded = signal(false);
  templateUnavailable = signal(false);
  templateNotEnabled = signal(false);
  templatePrompt() {
    if (this.working()) return '讀取範本中…';
    if (this.templateNotEnabled()) return '目前環境尚未開放範本';
    if (this.templateUnavailable()) return '範本 API 讀取失敗';
    if (!this.templatesLoaded()) return '範本尚未載入';
    return this.templates().length ? '尚未選擇範本' : '尚未建立範本';
  }
  private unavailableFeature(e: { status?: number; error?: { message?: string } }) {
    // Only the existing explicit API response means the feature is unprovisioned.
    if (e.status !== 503 || e.error?.message !== '範本儲存尚未完成資料庫準備') return false;
    this.templateNotEnabled.set(true);
    this.templates.set([]);
    this.selection = '';
    this.savingTemplate.set(false);
    this.error.set('');
    return true;
  }
  selection = '';
  message = fadingNotice();
  error = signal('');
  working = signal(false);
  savingTemplate = signal(false);
  templateName = '';
  includeText = false;
  uncertain = false;
  ngOnInit() {
    if (this.area() === 'basic') this.loadTemplates();
  }
  loadTemplates() {
    this.error.set('');
    this.templateUnavailable.set(false);
    this.templateNotEnabled.set(false);
    this.working.set(true);
    this.api.list().subscribe({
      next: (r) => {
        this.templatesLoaded.set(true);
        this.templates.set(r.items.filter((t) => parseProductLayout(t.layout)));
        if (!this.templates().some((t) => t.id === this.selection)) this.selection = '';
        this.working.set(false);
        this.uncertain = false;
      },
      error: (e) => {
        this.working.set(false);
        if (this.unavailableFeature(e)) return;
        this.templateUnavailable.set(true);
        this.selection = '';
        this.error.set('範本 API 讀取失敗，可重新載入；仍可自行編排並儲存商品。');
      },
    });
  }
  saveTemplate() {
    if (this.disabled() || this.working() || this.uncertain || this.templateNotEnabled()) return;
    if (!this.templateName.trim() || this.templateName.trim().length > 80) {
      this.error.set('請填寫 1～80 字的範本名稱。');
      return;
    }
    const v = parseProductLayout(this.value());
    if (!v) {
      this.error.set('請先完成欄位名稱及內容。');
      return;
    }
    const layout = {
      ...v,
      attributes: v.attributes.map((a) => ({ ...a, value: this.includeText ? a.value : '' })),
      sections: v.sections.map((s) => ({ ...s, body: this.includeText ? s.body : '' })),
    };
    this.working.set(true);
    this.error.set('');
    this.api.save(this.templateName.trim(), layout).subscribe({
      next: (t) => {
        this.templates.update((rows) => [t, ...rows]);
        this.selection = t.id;
        this.working.set(false);
        this.savingTemplate.set(false);
        this.templateName = '';
        this.includeText = false;
        this.message.set('範本已儲存，下次新增商品時可套用。');
      },
      error: (e) => {
        this.working.set(false);
        if (this.unavailableFeature(e)) return;
        this.uncertain = e.status === 0;
        this.error.set(
          this.uncertain
            ? '儲存結果不明，請先重新載入範本確認，勿重送。'
            : e.error?.message || '範本儲存失敗，請重試。',
        );
      },
    });
  }
  async deleteTemplate() {
    const t = this.templates().find((t) => t.id === this.selection);
    if (
      !t ||
      this.working() ||
      this.disabled() ||
      !(await this.dialog.confirm(`刪除範本「${t.name}」？不會影響已建立的商品。`, { okText: '刪除', danger: true }))
    )
      return;
    this.working.set(true);
    this.error.set('');
    this.api.remove(t.id).subscribe({
      next: () => {
        this.templates.update((rows) => rows.filter((r) => r.id !== t.id));
        this.selection = '';
        this.working.set(false);
        this.message.set('範本已刪除。');
      },
      error: (e) => {
        this.working.set(false);
        if (this.unavailableFeature(e)) return;
        this.error.set(e.error?.message || '範本刪除失敗。');
      },
    });
  }
  patch(change: Partial<ProductLayout>) {
    if (!this.disabled()) this.valueChange.emit({ ...this.value(), ...change });
  }
  applyTemplate() {
    const saved = this.templates().find((t) => t.id === this.selection);
    const template = saved && parseProductLayout(saved.layout);
    if (!template || this.disabled() || this.working()) return;
    const old = this.value();
    const usedSections = new Set<number>(),
      usedAttributes = new Set<number>();
    const sections = template.sections.map((s) => {
      const index = old.sections.findIndex(
        (r, i) => !usedSections.has(i) && r.title === s.title && !!r.body.trim(),
      );
      if (index < 0) return { ...s };
      usedSections.add(index);
      return { ...old.sections[index] };
    });
    old.sections.forEach((s, i) => {
      if (s.body.trim() && !usedSections.has(i)) sections.push({ ...s });
    });
    const attributes = template.attributes.map((a) => {
      const index = old.attributes.findIndex(
        (r, i) => !usedAttributes.has(i) && r.label === a.label && !!r.value.trim(),
      );
      if (index < 0) return { ...a };
      usedAttributes.add(index);
      return { ...old.attributes[index] };
    });
    old.attributes.forEach((a, i) => {
      if (a.value.trim() && !usedAttributes.has(i)) attributes.push({ ...a });
    });
    if (sections.length > 16 || attributes.length > 12) {
      this.message.set('欄位已達上限，請先整理現有內容。');
      return;
    }
    this.patch({
      template: template.template,
      showSkinTypes: template.showSkinTypes || old.showSkinTypes,
      sections,
      attributes,
    });
    this.message.set('已套用範本，已填寫的內容已保留。');
  }
  updateAttribute(index: number, key: 'label' | 'value', text: string) {
    this.patch({
      attributes: this.value().attributes.map((a, i) => (i === index ? { ...a, [key]: text } : a)),
    });
  }
  updateSection(index: number, key: 'title' | 'body', text: string) {
    this.patch({
      sections: this.value().sections.map((s, i) => (i === index ? { ...s, [key]: text } : s)),
    });
  }
  addAttribute() {
    if (this.value().attributes.length < 12)
      this.patch({ attributes: [...this.value().attributes, { label: '新增資訊', value: '' }] });
  }
  addSection() {
    if (this.value().sections.length < 16)
      this.patch({ sections: [...this.value().sections, { title: '新增內容', body: '' }] });
  }
  async remove(area: 'attributes' | 'sections', index: number) {
    const row = this.value()[area][index];
    if (!row) return;
    const content = 'body' in row ? row.body : row.value;
    if (content.trim() && !(await this.dialog.confirm('確定移除此欄位及已填寫的內容？', { okText: '移除', danger: true }))) return;
    this.patch({ [area]: this.value()[area].filter((_, i) => i !== index) });
  }
  move(area: 'attributes' | 'sections', index: number, direction: number) {
    const rows = [...this.value()[area]],
      to = index + direction;
    if (to < 0 || to >= rows.length) return;
    [rows[index], rows[to]] = [rows[to], rows[index]];
    this.patch({ [area]: rows });
  }
}
