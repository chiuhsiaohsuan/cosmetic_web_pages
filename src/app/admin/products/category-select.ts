import { Component, computed, forwardRef, inject, input, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { CategoryService, ProductCategory } from '../../services/category';
@Component({
  selector: 'app-category-select',
  imports: [RouterLink],
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => CategorySelect), multi: true },
  ],
  template: `
    <label
      ><span class="field-label">商品分類<span class="req" aria-hidden="true">*</span></span>
      <select
        aria-label="商品分類"
        [value]="value()"
        [disabled]="disabled() || loading() || !!error()"
        (change)="select($any($event.target).value)"
        (blur)="onTouched()"
      >
        <option value="" [selected]="value() === ''">請選擇商品分類</option>
        @for (row of options(); track row.id) {
          <option [value]="row.id" [selected]="value() === '' + row.id">
            {{ row.group_name ? row.group_name + ' / ' : '' }}{{ row.name }}{{ usable(row) ? '' : '（已停用，僅可保留原分類）' }}
          </option>
        }
      </select>
    </label>
    @if (loading()) {
      <p role="status">商品分類載入中…</p>
    }
    @if (error()) {
      <p role="alert">{{ error() }} <button type="button" (click)="load()">重試</button></p>
    }
    @if (retainedInactive()) {
      <p>原商品分類已停用，可保留原關聯；改選時請使用啟用分類。</p>
    }
    @if (!loading() && !error() && !activeCount()) {
      <p>
        目前沒有可用分類，新增或移轉商品前請先至
        <a routerLink="/admin/product-categories">商品分類</a> 建立或啟用分類。
      </p>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      label {
        display: block;
      }
      select {
        display: block;
        width: 100%;
        max-width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 12px;
        margin: 8px 0;
        border: 1px solid #aaa;
        border-radius: 4px;
        background: white;
      }
      p {
        overflow-wrap: anywhere;
      }
      button {
        padding: 8px 12px;
      }
    `,
  ],
})
export class CategorySelect implements ControlValueAccessor {
  private service = inject(CategoryService);
  retainedId = input<number | null>(null);
  division=input('');
  rows = signal<ProductCategory[]>([]);
  value = signal('');
  disabled = signal(false);
  loading = signal(false);
  error = signal('');
  options = computed(() =>
    this.rows().filter((c) => (!this.division()||c.division_slug===this.division())&&(this.usable(c) || Number(c.id) === this.retainedId())),
  );
  usable(c:ProductCategory){return c.is_active && (c.group_id == null || !!c.group_is_active);}
  activeCount = computed(() => this.options().filter((c) => this.usable(c)).length);
  retainedInactive = computed(() =>
    this.rows().some((c) => Number(c.id) === this.retainedId() && !this.usable(c)),
  );
  onChange: (value: string) => void = () => {};
  onTouched = () => {};
  ngOnInit() {
    this.load();
  }
  load() {
    this.loading.set(true);
    this.error.set('');
    this.service.adminList().subscribe({
      next: (rows) => {
        this.rows.set(rows);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('商品分類載入失敗');
        this.loading.set(false);
      },
    });
  }
  writeValue(value: unknown) {
    this.value.set(value == null ? '' : String(value));
  }
  registerOnChange(fn: (value: string) => void) {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void) {
    this.onTouched = fn;
  }
  setDisabledState(disabled: boolean) {
    this.disabled.set(disabled);
  }
  select(value: string) {
    this.value.set(value);
    this.onChange(value);
    this.onTouched();
  }
}
