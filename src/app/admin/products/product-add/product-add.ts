import { fadingNotice } from '../../admin-notice';
import { Component, ElementRef, inject, signal, OnDestroy, HostListener } from '@angular/core';
import { dialogs } from '../../../shared/dialog';
import { focusFirstInvalid } from '../../../shared/form-guard';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { CategorySelect } from '../category-select';
import { ProductLayoutEditor } from '../product-layout-editor';
import { newProductLayout, parseProductLayout } from '../../../shared/product-content';
import { ProductService } from '../../../services/product';
import { variantInputError } from '../../../shared/product-variants';
import { BUSINESS_DEMO, BUSINESS_DIVISIONS, divisionFor } from '../../../shared/business-divisions';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { SKU_DEMO_PORT } from '../../../shared/sku-demo-port';
import imageCompression from 'browser-image-compression';
import { Observable, finalize, of, switchMap, tap } from 'rxjs';

@Component({
  selector: 'app-product-add',
  imports: [ReactiveFormsModule, CategorySelect, ProductLayoutEditor, RouterLink],
  templateUrl: './product-add.html',
  styleUrl: './product-add.css',
})
export class ProductAdd implements OnDestroy {
  protected readonly dialog = dialogs;
  readonly steps = ['基本資訊', '商品圖片', '規格與價格', '展示內容'];
  currentStep = signal(0);
  private leavingConfirmed = false;
  goStep(step: number) {
    if (step < 0 || step > 3 || this.submitting()) return;
    this.currentStep.set(step);
  }
  stepError(step: number): boolean {
    if (step === 0) return !this.productForm.value.name?.trim() || !this.productForm.value.category_id;
    if (step === 1) return !this.businessDemo && !this.isEdit && !this.mainImage;
    if (step === 2) return this.rows().some(r => ['product_code', 'variant_label', 'price', 'member_price', 'stock'].some(k => !!this.rowError(r, k))) || (!this.businessDemo && !!variantInputError(this.productForm.value));
    return !parseProductLayout(this.layoutForSave());
  }
  stepStatus(step: number) {
    if (this.stepError(step)) {
      const controls = this.productForm.controls;
      const touchedError = step === 0
        ? (!this.productForm.value.name?.trim() && controls.name.touched) || (!this.productForm.value.category_id && controls.category_id.touched)
        : step === 2
          ? this.rows().some(row => ['product_code', 'variant_label', 'price', 'member_price', 'stock'].some(key => row.get(key)?.touched && !!this.rowError(row, key))) || (!!this.legacyVariantError && (controls.variant_group.touched || controls.variant_label.touched))
          : step === 3;
      return this.attempted() || touchedError ? '有錯誤' : '未完成';
    }
    if (step === 1 && !this.mainImage && !this.mainImagePreview() && (this.businessDemo || this.isEdit)) return '選填';
    if (step === 3) {
      const layout = this.contentLayout();
      const hasContent = layout.sections.some(s => !!s.body.trim()) || layout.attributes.some(a => !!a.value.trim()) || layout.showSkinTypes || this.existingDetails().length > 0 || this.detailImages.length > 0;
      if (!hasContent) return '選填';
    }
    return '已完成';
  }
  protected validateSteps() {
    this.attempted.set(true);
    this.rows().forEach(r => r.markAllAsTouched());
    const first = this.steps.findIndex((_, i) => this.stepError(i));
    if (first < 0) return true;
    this.goStep(first);
    // After the step is shown, take the admin to the first marked field in it.
    void focusFirstInvalid(this.host.nativeElement);
    this.contentError.set(first === 1 ? '請上傳商品共用主圖' : first === 3 ? '請確認自訂欄位名稱、內容及長度。' : '請完成標示的必填欄位與規格。');
    return false;
  }
  hasUnsavedChanges() {
    return !this.leavingConfirmed && (this.dirty() || this.productForm.dirty || this.rows().some(r => r.dirty));
  }
  async canDeactivate() {
    return !this.hasUnsavedChanges() || this.dialog.confirm('尚有未儲存的變更，確定離開商品表單？', { okText: '離開', cancelText: '留在此頁' });
  }
  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(event: BeforeUnloadEvent) {
    if (this.hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; }
  }
  protected saved() {
    this.dirty.set(false);
    this.productForm.markAsPristine();
    this.rows().forEach(r => r.markAsPristine());
  }
  readonly isEdit: boolean = false;
  loading = signal(false);
  loadError = signal('');
  originalCategoryId = signal<number|null>(null);
  skuFamilyId = signal<string | null>(null);
  canRemove(row: FormGroup) { return this.rows().length > 1; }
  rowState(row: FormGroup) { return ''; }
  hasOwnImage(row: FormGroup) { return this.rowImages.has(row); }
  revertMainImage() {
    if (this.locked) return;
    if (this.mainImagePreview()) URL.revokeObjectURL(this.mainImagePreview()!);
    this.mainImage = null;
    this.mainData = '';
    this.mainImagePreview.set(null);
    this.dirty.set(true);
  }
  get saveDisabled() { return this.submitting() || this.processingImages() || this.rows().length !== 1; }
  onFormInput() { this.dirty.set(true); if(!this.locked)this.contentError.set(''); }
  stockReadOnly(row: FormGroup) { return false; }
  existingDetails = signal<string[]>([]);
  imageUrl(path: string) { return this.productService.getImageUrl(path); }
  removeExistingImage(index: number) { this.existingDetails.update(images=>images.filter((_,i)=>i!==index)); this.dirty.set(true); }
  moveExistingImage(index: number, direction: number) { this.existingDetails.update(images=>{const next=[...images],target=index+direction;if(target>=0&&target<next.length)[next[index],next[target]]=[next[target],next[index]];return next;});this.dirty.set(true); }
  reload() {}

  skuPort = inject(SKU_DEMO_PORT);
  businessDemo = inject(BUSINESS_DEMO);
  divisions = BUSINESS_DIVISIONS;
  categoryMessage = signal('');
  changeDivision(slug: string) {
    if (this.businessDemo && divisionFor(slug)) {
      const selected = Number(this.productForm.value.category_id);
      const valid = this.skuPort?.categories(slug).some((c) => c.id === selected);
      this.productForm.patchValue({ division_slug: slug, ...(valid ? {} : { category_id: '' }) });
      this.productForm.markAsDirty();
      this.categoryMessage.set(selected && !valid ? '已清除不屬於此業務的分類，請重新選擇。' : '');
    }
  }
  ngOnInit() {
    if (this.businessDemo) {
      const slug = this.route.snapshot.queryParamMap.get('division') || 'beauty';
      this.productForm.patchValue({ division_slug: divisionFor(slug) ? slug : 'beauty' });
    }
  }
  contentLayout = signal({ ...newProductLayout(), attributes: [], sections: [] } as ReturnType<typeof newProductLayout>);
  contentError = signal('');
  submitting = signal(false);
  processingImages = signal(false);
  protected detailData = new Map<File, string>();
  createdProductId = signal<number | null>(null);
  demoProductId = signal<number | null>(null);
  dirty = signal(false);
  message = fadingNotice();
  attempted = signal(false);
  rowImages = new Map<FormGroup, { file: File; url: string; data: string }>();
  private imageSerial = new Map<object, number>();
  protected disposed = false;
  protected mainData = '';

  protected productService = inject(ProductService);

  protected fb = inject(FormBuilder);

  protected router = inject(Router);
  protected host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected route = inject(ActivatedRoute);
  skinTypes = [
    { id: 1, name: '乾性' },
    { id: 2, name: '油性' },
    { id: 3, name: '敏弱' },
    { id: 4, name: '中性' },
    { id: 5, name: '混合' },
  ];
  onSkinTypeChange(event: Event, skinTypeId: number) {
    const checkbox = event.target as HTMLInputElement;

    if (checkbox.checked) {
      this.selectedSkinTypes.push(skinTypeId);
    } else {
      this.selectedSkinTypes = this.selectedSkinTypes.filter((id) => id !== skinTypeId);
    }

    this.dirty.set(true);
  }
  selectedSkinTypes: number[] = [];

  productForm = this.fb.group({
    division_slug: [''],
    product_code: ['', [Validators.required, Validators.pattern(/^[-A-Za-z0-9_]{1,64}$/)]],
    variant_group: [''],
    variant_label: [''],
    catalog_visibility: ['public'],
    fulfillment_type: ['physical'],
    name: ['', Validators.required],
    description: [''],

    category_id: ['', Validators.required],

    price: [0],
    member_price: [null as number | null, [Validators.min(0)]],
    active: [false],

    specification: [''],

    storage: [''],

    usage: [''],

    notice: [''],

    stock: [0],

    isHot: [0],
  });
  rows = signal<FormGroup[]>([this.productForm]);
  get demoAvailable() {
    return this.businessDemo && !!this.skuPort;
  }
  get locked() {
    return (
      this.submitting() ||
      this.processingImages() ||
      !!this.createdProductId() ||
      !!this.demoProductId()
    );
  }
  addSku() {
    if (!this.demoAvailable || this.locked || this.rows().length >= 30) return;
    this.rows.update((rows) => [
      ...rows,
      this.fb.group({
        product_code: ['', Validators.required],
        variant_label: ['', Validators.required],
        price: [0],
        member_price: [null as number | null],
        stock: [0],
        active: [false],
      }),
    ]);
    this.dirty.set(true);
  }
  removeSku(row: FormGroup) {
    if (this.locked || this.rows().length === 1) return;
    const image = this.rowImages.get(row);
    if (image) URL.revokeObjectURL(image.url);
    this.rowImages.delete(row);
    this.imageSerial.set(row, (this.imageSerial.get(row) || 0) + 1);
    this.rows.update((rows) => rows.filter((r) => r !== row));
    this.dirty.set(true);
  }
  rowError(row: FormGroup, field: string) {
    const v = row.getRawValue();
    if (field === 'product_code') {
      if (!/^[-A-Za-z0-9_]{1,64}$/.test(v.product_code || ''))
        return '請輸入1～64碼英文、數字、連字號或底線';
      if (
        this.rows().filter(
          (r) =>
            String(r.value.product_code).trim().toUpperCase() ===
            v.product_code.trim().toUpperCase(),
        ).length > 1
      )
        return '規格代碼不可重複';
    }
    if (field === 'variant_label') {
      if (this.rows().length > 1 && !v.variant_label?.trim()) return '請填寫規格名稱或容量';
      if (
        (v.variant_label || '').length > 80 ||
        /[\u0000-\u001f\u007f]/.test(v.variant_label || '')
      )
        return '規格名稱格式不正確';
      if (
        v.variant_label &&
        this.rows().filter(
          (r) =>
            String(r.value.variant_label).trim().normalize('NFC').toLowerCase() ===
            v.variant_label.trim().normalize('NFC').toLowerCase(),
        ).length > 1
      )
        return '規格組合不可重複';
    }
    if (['price', 'stock', 'member_price'].includes(field)) {
      const value = v[field];
      if (field === 'member_price' && (value === null || value === '')) return '';
      const validAmount = typeof value === 'number' && Number.isFinite(value) && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)) && value <= 2147483647;
      const validStock = Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
      if (field === 'stock' ? !validStock : !validAmount) return field === 'stock' ? '請輸入有效的非負整數' : '金額最多兩位小數';
      if (field === 'member_price' && value > v.price) return '會員價不可高於一般售價';
    }
    return '';
  }
  showError(row: FormGroup, field: string) {
    return this.attempted() || row.get(field)?.touched ? this.rowError(row, field) : '';
  }
  get complete() {
    return (
      !!this.productForm.value.name?.trim() &&
      !!this.productForm.value.category_id &&
      this.rows().every(
        (r) =>
          !['product_code', 'variant_label', 'price', 'member_price', 'stock'].some((k) =>
            this.rowError(r, k),
          ),
      )
    );
  }
  get legacyVariantError() { return this.businessDemo ? '' : variantInputError(this.productForm.value); }
  layoutChanged(value: ReturnType<typeof newProductLayout>) {
    this.contentLayout.set(value);
    this.dirty.set(true);
  }
  layoutForSave() {
    const layout = structuredClone(this.contentLayout()),
      description = this.productForm.value.description?.trim();
    if (description) {
      const intro = layout.sections.find((s) => s.title === '商品介紹');
      if (intro) intro.body = description;
      else layout.sections.unshift({ title: '商品介紹', body: description });
    }
    return layout;
  }
  async cancel() {
    if (this.submitting()) return;
    if (
      (this.dirty() || this.productForm.dirty || this.rows().some((r) => r.dirty)) &&
      !(await this.dialog.confirm(
        this.createdProductId()
          ? '商品已建立，尚未完成的圖片可稍後處理。返回商品管理？'
          : '尚有未儲存的變更，確定返回商品管理？',
        { okText: '返回商品管理', cancelText: '留在此頁' },
      ))
    )
      return;
    this.leavingConfirmed = true;
    this.router.navigate(['/admin/products']).then(ok => { if (!ok) this.leavingConfirmed = false; });
  }
  previewImage(row: FormGroup) {
    return this.rowImages.get(row)?.url || this.mainImagePreview();
  }
  useCommon(row: FormGroup) {
    const image = this.rowImages.get(row);
    if (image) URL.revokeObjectURL(image.url);
    this.rowImages.delete(row);
    this.imageSerial.set(row, (this.imageSerial.get(row) || 0) + 1);
    this.dirty.set(true);
  }
  async onSkuImage(event: Event, row: FormGroup) {
    if (!this.demoAvailable || this.locked) return;
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file || !this.validImage(file)) return;
    (event.target as HTMLInputElement).value = '';
    const serial = (this.imageSerial.get(row) || 0) + 1;
    this.imageSerial.set(row, serial);
    this.processingImages.set(true);
    try{const data = await this.readData(file);
      if (this.disposed || this.imageSerial.get(row) !== serial || !this.rows().includes(row)) return;
      this.useCommon(row);this.rowImages.set(row, { file, url: URL.createObjectURL(file), data });this.dirty.set(true);this.contentError.set('');
    }catch{this.contentError.set('圖片讀取失敗，請重新選擇');}finally{this.processingImages.set(false);}
  }
  private validImage(file: File) {
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      file.size > 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */ ||
      file.size === 0
    ) {
      this.contentError.set('圖片限 PNG / JPEG / WebP，每張最多 40 MB（過大的圖片會自動縮小）');
      return false;
    }
    return true;
  }
  private readData(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(Error('圖片讀取失敗'));
      reader.readAsDataURL(file);
    });
  }
  saveDemo() {
    if (!this.demoAvailable || this.locked) return;
    if (!this.validateSteps()) return;
    this.attempted.set(true);
    if (!this.complete) {
      this.contentError.set('請完成標示的必填欄位與規格。');
      return;
    }
    try {
      const f = this.productForm.getRawValue();
      const id = this.skuPort!.save({
        id: 0,
        name: f.name!.trim(),
        description: f.description || '',
        isHot: !!f.isHot,
        division: f.division_slug || 'beauty',
        category: '',
        categoryId: Number(f.category_id),
        image: this.mainData || 'demo-701.svg',
        contentLayout: this.layoutForSave(),
        detailImages: this.detailImages.map((f) => this.detailData.get(f) || ''),
        skus: this.rows().map((r) => {
          const v = r.getRawValue();
          return {
            id: null,
            code: v.product_code,
            label: v.variant_label?.trim() || '標準規格',
            price: v.price,
            memberPrice: v.member_price ?? v.price,
            stock: v.stock,
            active: !!v.active,
            image: this.rowImages.get(r)?.data || '',
          };
        }),
      });
      this.demoProductId.set(id);
      this.contentError.set('');
      this.message.set('Demo 預覽已建立，僅保存在本分頁合成資料，非正式商品。');
      this.dirty.set(false);
      this.rows().forEach((r) => r.markAsPristine());
      this.productForm.markAsPristine();
    } catch (e) {
      this.contentError.set(e instanceof Error ? e.message : 'Demo 預覽失敗');
    }
  }
  ngOnDestroy() {
    this.disposed = true;
    if (this.mainImagePreview()) URL.revokeObjectURL(this.mainImagePreview()!);
    this.detailImagePreviews().forEach((u) => URL.revokeObjectURL(u));
    this.rowImages.forEach((i) => URL.revokeObjectURL(i.url));
  }

  mainImage: File | null = null;
  detailImages: File[] = [];

  mainImagePreview = signal<string | null>(null);
  detailImagePreviews = signal<string[]>([]);
  draggedDetailImageIndex: number | null = null;

  // 壓縮圖片
  async compressImage(file: File) {
    const options = {
      maxSizeMB: 0.5,

      maxWidthOrHeight: 1200,

      useWebWorker: false,
    };

    try {
      return await imageCompression(file, options);
    } catch (error) {
      console.log('圖片壓縮失敗', error);

      return file;
    }
  }

  // 商品主圖
  async onMainImageSelected(event: any) {
    const file = event.target.files[0];

    if (!file || this.locked || !this.validImage(file)) {
      return;
    }
    event.target.value = '';

    const serial = (this.imageSerial.get(this) || 0) + 1;
    this.imageSerial.set(this, serial);

    // 如果之前有預覽，先釋放
    this.processingImages.set(true);
    const compressed = await this.compressImage(file);
    let data = '';
    try {
      if (this.businessDemo) data = await this.readData(compressed);
    } catch {
      this.processingImages.set(false);
      this.contentError.set('圖片讀取失敗，請重新選擇');
      return;
    }
    this.processingImages.set(false);
    if (this.disposed || this.imageSerial.get(this) !== serial) return;
    const oldPreview = this.mainImagePreview();
    if (oldPreview) URL.revokeObjectURL(oldPreview);
    this.mainImage = compressed;
    this.mainData = data;
    this.dirty.set(true);
    this.contentError.set('');

    // 建立新的預覽 URL
    const previewUrl = URL.createObjectURL(this.mainImage);

    this.mainImagePreview.set(previewUrl);
  }

  // 產品特色圖片(多張)
  async onDetailImagesSelected(event: any) {
    const files: File[] = Array.from(event.target.files);
    if (this.locked) return;
    if (this.detailImages.length + files.length > 10) {
      this.contentError.set('商品介紹圖片最多10張');
      return;
    }
    if (files.some((f) => !this.validImage(f))) return;

    // 保留既有圖片，將這次選取的圖片加到清單最後方
    const previews = [...this.detailImagePreviews()];
    this.processingImages.set(true);
    try {
      for (const file of files) {
        // 壓縮
        const compressed = await this.compressImage(file);

        // 儲存壓縮後圖片
        if (this.disposed) return;
        if (this.businessDemo) this.detailData.set(compressed, await this.readData(compressed));
        if (this.disposed) return;
        this.detailImages.push(compressed);

        // 建立預覽
        const previewUrl = URL.createObjectURL(compressed);

        previews.push(previewUrl);
      }

      this.detailImagePreviews.set(previews);

      // 清空欄位，讓使用者可再次選取同一張圖片。
      event.target.value = '';
      this.dirty.set(true);
    } catch {
      this.contentError.set('圖片讀取失敗，請重新選擇');
      this.detailImagePreviews.set(previews);
    } finally {
      this.processingImages.set(false);
    }
  }

  removeDetailImage(index: number): void {
    this.dirty.set(true);
    const previews = [...this.detailImagePreviews()];
    const [removedPreview] = previews.splice(index, 1);

    if (removedPreview) {
      URL.revokeObjectURL(removedPreview);
    }

    this.detailImages.splice(index, 1);
    this.detailImagePreviews.set(previews);
  }

  onDetailImageDragStart(index: number): void {
    this.draggedDetailImageIndex = index;
  }

  onDetailImageDrop(event: DragEvent, targetIndex: number): void {
    event.preventDefault();

    const sourceIndex = this.draggedDetailImageIndex;
    this.draggedDetailImageIndex = null;

    if (sourceIndex === null || sourceIndex === targetIndex) {
      return;
    }

    const images = [...this.detailImages];
    const previews = [...this.detailImagePreviews()];
    const [image] = images.splice(sourceIndex, 1);
    const [preview] = previews.splice(sourceIndex, 1);

    images.splice(targetIndex, 0, image);
    previews.splice(targetIndex, 0, preview);

    this.detailImages = images;
    this.detailImagePreviews.set(previews);
    this.dirty.set(true);
  }

  onDetailImageDragEnd(): void {
    this.draggedDetailImageIndex = null;
  }

  addProduct() {
    if (this.submitting() || this.processingImages()) return;
    if (this.businessDemo || this.rows().length !== 1 || this.rows()[0] !== this.productForm) {
      this.contentError.set('規格 Demo 不可提交至正式單規格 API');
      return;
    }
    if (this.createdProductId()) {
      this.retryImages();
      return;
    }
    if (!this.validateSteps()) return;
    this.attempted.set(true);
    this.productForm.markAllAsTouched();
    if (!this.complete) {
      this.contentError.set('請完成標示的必填欄位與規格。');
      return;
    }
    if (!this.mainImage) {
      this.contentError.set('請上傳商品共用主圖');
      return;
    }
    const variantError = variantInputError(this.productForm.value);
    if (variantError) {
      this.contentError.set(variantError);
      return;
    }
    if (Number(this.productForm.value.member_price) > Number(this.productForm.value.price)) {
      this.contentError.set('會員價不可高於一般售價');
      return;
    }
    if (this.submitting() || this.productForm.invalid) {
      return;
    }

    if (!parseProductLayout(this.layoutForSave())) {
      this.contentError.set('請確認自訂欄位名稱、內容及長度。');
      return;
    }
    this.contentError.set('');
    this.submitting.set(true);

    const formData = new FormData();
    if (this.businessDemo)
      formData.append('division_slug', this.productForm.value.division_slug || '');
    for (const key of ['product_code', 'variant_group', 'variant_label'] as const)
      formData.append(key, this.productForm.value[key] ?? '');

    formData.append('name', this.productForm.value.name ?? '');

    formData.append('category_id', this.productForm.value.category_id ?? '');
    formData.append('catalog_visibility', this.productForm.value.catalog_visibility ?? 'public');
    formData.append('fulfillment_type', this.productForm.value.fulfillment_type ?? 'physical');

    (this.contentLayout().showSkinTypes ? this.selectedSkinTypes : []).forEach((id) => {
      formData.append('skin_type', String(id));
    });

    formData.append('price', String(this.productForm.value.price ?? 0));
    formData.append(
      'member_price',
      String(this.productForm.value.member_price ?? this.productForm.value.price),
    );
    formData.append('content_layout', JSON.stringify(this.layoutForSave()));

    formData.append('specification', this.productForm.value.specification ?? '');

    formData.append('storage', this.productForm.value.storage ?? '');

    formData.append('usage', this.productForm.value.usage ?? '');

    formData.append('notice', this.productForm.value.notice ?? '');

    formData.append('stock', String(this.productForm.value.stock ?? 0));

    formData.append('isHot', String(this.productForm.value.isHot ? 1 : 0));

    // 商品主圖
    if (this.mainImage) {
      formData.append('image', this.mainImage);
    }

    const save$: Observable<unknown> = this.productService
      .addProduct(formData)
      .pipe(tap((res) => this.createdProductId.set(res.id)));
    save$
      .pipe(
        switchMap(() =>
          this.detailImages.length
            ? this.productService.uploadDetailImages(this.createdProductId()!, this.detailImages)
            : of(null),
        ),
        finalize(() => this.submitting.set(false)),
      )
      .subscribe({
        next: () => {
          this.saved();
          this.message.set('商品與圖片儲存成功');
          this.router.navigate(['/admin/products']);
        },
        error: (err) => this.contentError.set(err.error?.message || '儲存失敗，請檢查後重試'),
      });
  }
  private retryImages() {
    if (this.submitting() || !this.createdProductId()) return;
    this.submitting.set(true);
    this.contentError.set('');
    this.productService
      .uploadDetailImages(this.createdProductId()!, this.detailImages)
      .pipe(finalize(() => this.submitting.set(false)))
      .subscribe({
        next: () => { this.saved(); this.router.navigate(['/admin/products']); },
        error: (e) => this.contentError.set(e.error?.message || '圖片上傳失敗，請稍後重試'),
      });
  }
}
