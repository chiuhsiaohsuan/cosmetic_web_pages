import { Component, input, model } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { SortGroup, SortItem, moveItem } from '../../shared/sortable';
import { CONTENT_TEMPLATES, ContentLayout, ContentSection, ContentTemplateKey, layoutFromTemplate } from '../../shared/product-content-v2';

/**
 * Admin editor for the product page content: basic-info rows and content blocks (tabs).
 * Templates only fill in suggested titles; every row and block can be renamed, reordered or removed.
 */
@Component({
  selector: 'app-content-layout-editor',
  imports: [FormsModule, SortItem],
  styleUrl: './content-layout-editor.css',
  template: `
    <div class="templates">
      <span>套用範本</span>
      @for (t of templateKeys; track t) {
        <button type="button" class="chip" (click)="apply(t)">{{ templates[t].label }}</button>
      }
    </div>

    <h3>基本資訊 <small>顯示在商品頁的規格表，例如「容量：30ml」</small></h3>
    <div class="rows">
      @for (a of layout().attributes; track $index; let i = $index) {
        <div class="attr" [appSortItem]="i" [sortGroup]="attrSort" [sortHandleOnly]="true">
          <button type="button" class="handle" data-sort-handle (keydown)="keyMove($event, 'attributes', i)" aria-label="拖曳或用方向鍵調整此列順序" title="拖曳調整順序">⋮⋮</button>
          <input [ngModel]="a.label" (ngModelChange)="a.label = $event" [ngModelOptions]="{ standalone: true }" maxlength="30" placeholder="名稱" aria-label="基本資訊名稱" />
          <input [ngModel]="a.value" (ngModelChange)="a.value = $event" [ngModelOptions]="{ standalone: true }" maxlength="300" placeholder="內容（留空則不顯示）" aria-label="基本資訊內容" />
          <button type="button" class="icon danger" (click)="removeAttribute(i)" aria-label="刪除此列">✕</button>
        </div>
      }
      @if (layout().attributes.length < 12) { <button type="button" class="link" (click)="addAttribute()">＋ 新增一列</button> }
    </div>

    <h3>內容區塊 <small>前台以分頁顯示；「圖片」區塊會顯示上方的介紹圖片</small></h3>
    <div class="sections">
      @for (s of layout().sections; track $index; let i = $index) {
        <article class="block" [appSortItem]="i" [sortGroup]="sectionSort" [sortHandleOnly]="true">
          <button type="button" class="remove" (click)="removeSection(i)" [attr.aria-label]="'刪除區塊 ' + (s.title || i + 1)" title="刪除區塊">✕</button>
          <header>
            <button type="button" class="handle" data-sort-handle (keydown)="keyMove($event, 'sections', i)" aria-label="拖曳或用方向鍵調整區塊順序" title="拖曳調整順序">⋮⋮</button>
            <input class="title" [ngModel]="s.title" (ngModelChange)="s.title = $event" [ngModelOptions]="{ standalone: true }" maxlength="30" placeholder="分頁標題" aria-label="分頁標題" />
            <span class="kind">{{ s.kind === 'gallery' ? '圖片' : '文字' }}</span>
          </header>
          @if (s.kind === 'text') {
            <textarea [ngModel]="s.body" (ngModelChange)="setBody(s, $event)" [ngModelOptions]="{ standalone: true }" rows="5" maxlength="8000" placeholder="內容（留空則不顯示這個分頁）"></textarea>
          } @else {
            <p class="hint">顯示「介紹圖片」（{{ galleryCount() }} 張），可在上方調整圖片與順序。</p>
          }
        </article>
      } @empty { <p class="hint">尚無內容區塊，前台會顯示「商品介紹」文字與介紹圖片。</p> }
      @if (layout().sections.length < 10) {
        <div class="add-row">
          <button type="button" class="link" (click)="addSection('text')">＋ 文字區塊</button>
          @if (!hasGallery()) { <button type="button" class="link" (click)="addSection('gallery')">＋ 圖片區塊</button> }
        </div>
      }
    </div>`,
})
export class ContentLayoutEditor {
  private readonly dialog = dialogs;
  readonly layout = model.required<ContentLayout>();
  readonly galleryCount = input(0);
  readonly templates = CONTENT_TEMPLATES;
  readonly templateKeys = Object.keys(CONTENT_TEMPLATES) as ContentTemplateKey[];

  hasGallery() { return this.layout().sections.some((s) => s.kind === 'gallery'); }
  private hasContent() { return this.layout().attributes.some((a) => a.value.trim()) || this.layout().sections.some((s) => s.kind === 'text' && s.body.trim()); }
  async apply(key: ContentTemplateKey) {
    if (this.hasContent() && !(await this.dialog.confirm(`套用「${CONTENT_TEMPLATES[key].label}」範本會清除目前填寫的內容，確定嗎？`, { okText: '套用範本', danger: true }))) return;
    this.layout.set(layoutFromTemplate(key));
  }
  private update(fn: (l: ContentLayout) => void) { const next = structuredClone(this.layout()); fn(next); this.layout.set(next); }
  addAttribute() { this.update((l) => l.attributes.push({ label: '', value: '' })); }
  removeAttribute(i: number) { this.update((l) => l.attributes.splice(i, 1)); }
  addSection(kind: 'text' | 'gallery') {
    this.update((l) => l.sections.push(kind === 'gallery' ? { title: '產品特色', kind } : { title: '', kind, body: '' }));
  }
  removeSection(i: number) { this.update((l) => l.sections.splice(i, 1)); }
  move(i: number, d: number) { this.moveTo('sections', i, i + d); }
  /** Drag-and-drop groups; the handle also moves an item with the arrow keys. */
  readonly sectionSort = new SortGroup((from, to) => this.moveTo('sections', from, to));
  readonly attrSort = new SortGroup((from, to) => this.moveTo('attributes', from, to));
  private moveTo(list: 'sections' | 'attributes', from: number, to: number) {
    const rows = this.layout()[list] as unknown[];
    if (to < 0 || to >= rows.length || from === to) return;
    this.update((l) => {
      if (list === 'sections') l.sections = moveItem(l.sections, from, to);
      else l.attributes = moveItem(l.attributes, from, to);
    });
  }
  keyMove(event: KeyboardEvent, list: 'sections' | 'attributes', i: number) {
    const d = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!d) return;
    event.preventDefault();
    this.moveTo(list, i, i + d);
    const target = event.target as HTMLElement;
    setTimeout(() => (target.closest(list === 'sections' ? '.sections' : '.rows')?.querySelectorAll<HTMLElement>('.handle')[i + d])?.focus());
  }
  setBody(s: ContentSection, body: string) { if (s.kind === 'text') s.body = body; }
}
