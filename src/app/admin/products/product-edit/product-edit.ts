import { Component, signal } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { forkJoin, of, finalize, Observable } from 'rxjs';
import { ProductAdd } from '../product-add/product-add';
import { CategorySelect } from '../category-select';
import { ProductLayoutEditor } from '../product-layout-editor';
import { legacyProductLayout, parseProductLayout } from '../../../shared/product-content';
import { variantInputError } from '../../../shared/product-variants';
import { FamilyDraft } from '../../../shared/sku-demo-port';

/** Shared rendering and validation; no production SKU writer is provided. */
@Component({
  selector: 'app-product-edit',
  imports: [ReactiveFormsModule, RouterLink, CategorySelect, ProductLayoutEditor],
  templateUrl: '../product-add/product-add.html',
  styleUrls: ['../product-add/product-add.css'],
})
export class ProductEdit extends ProductAdd {
  override readonly isEdit = true;
  id = 0;
  private draft: FamilyDraft | null = null;
  private identities = new Map<FormGroup, number | null>();
  private existingSkuImages = new Map<FormGroup, string>();
  private commonRows = new Set<FormGroup>();
  private originalImage = '';
  private revision = '';
  private originalDetails: string[] = [];
  private imagePending = false;
  readonly blocked = signal(false);
  override hasOwnImage(row: FormGroup) {
    return (
      this.rowImages.has(row) || (!this.commonRows.has(row) && !!this.existingSkuImages.get(row))
    );
  }
  override get saveDisabled() {
    return super.saveDisabled || this.blocked() || this.loading() || !!this.loadError();
  }
  override revertMainImage() {
    if (this.processingImages() || this.submitting()) return;
    if (this.mainImagePreview()?.startsWith('blob:')) URL.revokeObjectURL(this.mainImagePreview()!);
    this.mainImage = null;
    this.mainData = '';
    this.mainImagePreview.set(this.originalImage ? this.imageUrl(this.originalImage) : null);
    this.dirty.set(true);
  }
  override get locked() {
    return super.locked || this.blocked() || this.loading() || !!this.loadError();
  }
  override ngOnInit() {
    this.id = Number(this.route.snapshot.paramMap.get('id'));
    if (!Number.isSafeInteger(this.id) || this.id <= 0) {
      this.loadError.set('商品編號無效，請返回商品管理。');
      return;
    }
    this.read();
  }
  override async reload() {
    if (this.submitting() || this.processingImages()) return;
    if ((this.dirty() || this.productForm.dirty) && !(await this.dialog.confirm('重新載入將捨棄目前輸入，確定繼續？', { okText: '重新載入', danger: true })))
      return;
    this.ngOnDestroy();
    this.disposed = false;
    this.mainImage = null;
    this.mainImagePreview.set(null);
    this.mainData = '';
    this.detailImages = [];
    this.detailImagePreviews.set([]);
    this.rowImages.clear();
    this.detailData.clear();
    this.createdProductId.set(null);
    this.demoProductId.set(null);
    this.blocked.set(false);
    this.attempted.set(false);
    this.contentError.set('');
    this.message.set('');
    this.imagePending = false;
    this.read();
  }
  private read() {
    this.loading.set(true);
    this.loadError.set('');
    this.identities.clear();
    this.existingSkuImages.clear();
    this.commonRows.clear();
    if (this.demoAvailable) {
      try {
        const d = this.skuPort!.load(this.id);
        this.draft = d;
        this.productForm.patchValue({
          isHot: d.isHot ? 1 : 0,
          name: d.name,
          description: d.description,
          division_slug: d.division,
          category_id: String(d.categoryId || ''),
        });
        this.contentLayout.set(d.contentLayout);
        this.originalCategoryId.set(d.categoryId || null);
        this.rows.set(
          d.skus.map((s, i) => {
            const row =
              i === 0
                ? this.productForm
                : this.fb.group({
                    product_code: '',
                    variant_label: '',
                    price: 0,
                    member_price: null as number | null,
                    stock: 0,
                    active: false,
                  });
            row.patchValue({
              product_code: s.code,
              variant_label: s.label,
              price: s.price,
              member_price: s.memberPrice,
              stock: s.stock,
              active: s.active,
            });
            this.identities.set(row, s.id);
            this.existingSkuImages.set(row, s.image);
            return row;
          }),
        );
        this.existingDetails.set(d.detailImages || []);
        this.originalDetails = [...this.existingDetails()];
        this.originalImage = d.image;
        this.mainImagePreview.set(this.imageUrl(d.image));
        this.pristine();
        this.loading.set(false);
      } catch (e) {
        this.loading.set(false);
        this.loadError.set(e instanceof Error ? e.message : '無法載入合成商品');
      }
      return;
    }
    forkJoin({
      product: this.productService.getProduct(this.id),
      skins: this.productService.getProductSkinTypes(this.id),
      images: this.productService.getDetailImages(this.id),
    }).subscribe({
      next: ({ product: p, skins, images }) => {
        if (!p?.id || String(p.id) !== String(this.id)) {
          this.loading.set(false);
          this.loadError.set('商品不存在或回傳資料不完整。');
          return;
        }
        const layout = parseProductLayout(p.content_layout);
        if (p.content_layout != null && !layout) {
          this.loading.set(false);
          this.loadError.set('商品內容版本尚不支援，已停止編輯。');
          return;
        }
        this.revision = typeof p.edit_revision === 'string' ? p.edit_revision : '';
        this.skuFamilyId.set(
          typeof p.family_id === 'string'
            ? p.family_id
            : Number.isSafeInteger(p.family_id) && p.family_id > 0
              ? String(p.family_id)
              : null,
        );
        this.productForm.patchValue({
          name: p.name,
          division_slug: p.division_slug || '',
          category_id: p.category_id ? String(p.category_id) : '',
          product_code: p.product_code || '',
          variant_group: p.variant_group || '',
          variant_label: p.variant_label || '',
          price: p.price,
          member_price: p.member_price ?? null,
          stock: p.stock,
          active: p.status === 'active',
          isHot: p.isHot ? 1 : 0,
          catalog_visibility: p.catalog_visibility || 'public',
          fulfillment_type: p.fulfillment_type || 'physical',
        });
        this.contentLayout.set(layout || legacyProductLayout(p));
        this.productForm.patchValue({
          description:
            this.contentLayout().sections.find((s) => s.title === '商品介紹')?.body || '',
          specification: p.specification || '',
          storage: p.storage || '',
          usage: p.usage || '',
          notice: p.notice || '',
        });
        this.selectedSkinTypes = skins.map((s) => Number(s.skin_type_id));
        this.originalImage = p.image || '';
        this.mainImagePreview.set(p.image ? this.imageUrl(p.image) : null);
        this.originalCategoryId.set(p.category_id || null);
        this.existingDetails.set(images.map((i) => i.image));
        this.originalDetails = [...this.existingDetails()];
        this.rows.set([this.productForm]);
        this.identities.set(this.productForm, this.id);
        this.pristine();
        this.loading.set(false);
        if (!this.revision) {
          this.blocked.set(true);
          this.contentError.set('伺服器尚未提供編輯版本，已停止儲存；請確認 API。');
        }
      },
      error: (e) => {
        this.loading.set(false);
        this.loadError.set(
          e.status === 404
            ? '找不到此商品。'
            : e.status === 403
              ? '沒有商品編輯權限。'
              : '商品或相關圖片資料載入失敗，請重新載入。',
        );
      },
    });
  }
  private pristine() {
    this.dirty.set(false);
    this.productForm.markAsPristine();
    this.rows().forEach((r) => r.markAsPristine());
  }
  override canRemove(row: FormGroup) {
    return this.rows().length > 1 && this.identities.get(row) == null;
  }
  override removeSku(row: FormGroup) {
    if (this.canRemove(row)) super.removeSku(row);
  }
  override stockReadOnly(row: FormGroup) {
    return this.identities.get(row) != null;
  }
  override rowState(row: FormGroup) {
    const id = this.identities.get(row);
    return id == null
      ? '尚未儲存'
      : this.demoAvailable && !row.value.active ? '已停用' : row.dirty || this.rowImages.has(row) || this.commonRows.has(row) ? '修改中' : '已儲存';
  }
  override previewImage(row: FormGroup) {
    return (
      this.rowImages.get(row)?.url ||
      (!this.commonRows.has(row) && this.existingSkuImages.get(row)
        ? this.imageUrl(this.existingSkuImages.get(row)!)
        : this.mainImagePreview())
    );
  }
  override useCommon(row: FormGroup) {
    super.useCommon(row);
    this.commonRows.add(row);
  }
  override changeDivision(slug: string) {
    if (!this.demoAvailable || this.locked) return;
    super.changeDivision(slug);
    this.categoryMessage.set('既有商品跨業務 / 分類搬移尚未開放，目前僅預覽分類，不能儲存搬移。');
  }
  override saveDemo() {
    if (!this.demoAvailable || this.locked || !this.draft) return;
    if (!this.validateSteps()) return;
    this.attempted.set(true);
    if (!this.complete) {
      this.contentError.set('請修正必填欄位與規格資料。');
      return;
    }
    const d = this.draft;
    try {
      const id = this.skuPort!.save({
        ...d,
        isHot: !!this.productForm.value.isHot,
        name: this.productForm.value.name!.trim(),
        description: this.productForm.value.description || '',
        division: this.productForm.value.division_slug || '',
        categoryId: Number(this.productForm.value.category_id),
        image: this.mainData || d.image,
        contentLayout: this.layoutForSave(),
        detailImages: [
          ...this.existingDetails(),
          ...this.detailImages.map((f) => this.detailData.get(f) || ''),
        ],
        skus: this.rows().map((row) => {
          const v = row.getRawValue(),
            id = this.identities.get(row) ?? null,
            original = d.skus.find((s) => s.id === id);
          return {
            id,
            code: v.product_code,
            label: v.variant_label?.trim() || '標準規格',
            price: v.price,
            memberPrice: v.member_price ?? v.price,
            stock: original?.stock ?? v.stock,
            active: !!v.active,
            image:
              this.rowImages.get(row)?.data ||
              (this.commonRows.has(row) ? '' : this.existingSkuImages.get(row) || ''),
          };
        }),
      });
      this.demoProductId.set(id);
      this.contentError.set('');
      this.message.set('Demo 修改已套用，僅保存在本分頁合成資料。');
      this.pristine();
    } catch (e) {
      this.contentError.set(e instanceof Error ? e.message : 'Demo 修改失敗');
    }
  }
  updateProduct() {
    this.addProduct();
  }
  override addProduct() {
    if (
      this.businessDemo ||
      this.submitting() ||
      this.processingImages() ||
      this.blocked() ||
      this.loading() ||
      this.loadError()
    )
      return;
    if (this.imagePending) {
      this.saveImages();
      return;
    }
    if (!this.validateSteps()) return;
    this.attempted.set(true);
    this.productForm.markAllAsTouched();
    const error = variantInputError(this.productForm.value);
    if (!this.complete || error || !parseProductLayout(this.layoutForSave())) {
      this.contentError.set(error || '請修正必填欄位、價格與商品內容。');
      return;
    }
    if (!this.revision) {
      this.contentError.set('缺少編輯版本，請重新載入。');
      return;
    }
    const v = this.productForm.getRawValue(),
      data = new FormData();
    for (const key of [
      'product_code',
      'variant_group',
      'variant_label',
      'name',
      'category_id',
      'specification',
      'storage',
      'usage',
      'notice',
      'catalog_visibility',
      'fulfillment_type',
    ] as const)
      data.append(key, String(v[key] ?? ''));
    data.append('price', String(v.price));
    data.append('member_price', String(v.member_price ?? v.price));
    data.append('expected_revision', this.revision);
    data.append('isHot', String(v.isHot ? 1 : 0));
    data.append('content_layout', JSON.stringify(this.layoutForSave()));
    data.append(
      'skin_types',
      JSON.stringify(this.contentLayout().showSkinTypes ? this.selectedSkinTypes : []),
    );
    if (this.mainImage) data.append('image', this.mainImage);
    // No stock, stock_version, familyId or oldImage in metadata writes.
    this.submitting.set(true);
    this.contentError.set('');
    this.productService.updateProduct(this.id, data).subscribe({
      next: () => {
        this.submitting.set(false);
        this.imagePending = true;
        this.createdProductId.set(this.id);
        this.message.set('商品資訊已儲存。');
        this.saveImages();
      },
      error: (e) => {
        this.submitting.set(false);
        if (e.status === 409) {
          this.blocked.set(true);
          this.contentError.set(
            '資料版本已變更，已保留目前輸入。請比對後重新載入，尚未覆寫他人修改。',
          );
        } else if (e.status === 0 || e.status >= 500 || e.error?.code === 'COMMIT_UNKNOWN') {
          this.blocked.set(true);
          this.contentError.set('儲存結果不明，請保留目前輸入並由商品管理查核；不會自動重送。');
        } else this.contentError.set(e.error?.message || '儲存失敗，請確認輸入。');
      },
    });
  }
  private saveImages() {
    this.submitting.set(true);
    this.contentError.set('');
    const changed = JSON.stringify(this.originalDetails) !== JSON.stringify(this.existingDetails());
    const request: Observable<unknown> = this.detailImages.length
      ? this.productService.uploadDetailImages(
          this.id,
          this.detailImages,
          this.existingDetails(),
          this.originalDetails,
        )
      : changed
        ? this.productService.updateExistingDetailImages(
            this.id,
            this.existingDetails(),
            this.originalDetails,
          )
        : of(null);
    request.pipe(finalize(() => this.submitting.set(false))).subscribe({
      next: () => {
        this.imagePending = false;
        this.pristine();
        this.message.set('商品修改成功。');
        this.router.navigate(['/admin/products']);
      },
      error: (e) => {
        this.contentError.set('商品資訊已儲存；介紹圖片處理失敗，目前輸入已保留。');
        if (e.status === 0 || e.status >= 500) {
          this.blocked.set(true);
          this.contentError.set('商品資訊已儲存；圖片處理結果不明，請先查核，勿重複提交。');
        }
      },
    });
  }
}
