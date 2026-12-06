import { MoneyPipe } from '../../../shared/money.pipe';
import { multiplyMoney, sumMoney } from '../../../shared/money';
import { Component, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CategoryService, ProductCategory, CategoryGroup } from '../../../services/category';
import { RECIPIENT_AREAS } from '../../../member/address-fields';
import { ProductService } from '../../../services/product';
import { AdminMemberService } from '../../../services/admin-member';
import { AdminOrderService } from '../../../services/admin-order';
import { EMAIL_MAX_LENGTH, normalizeEmail } from '../../../services/email-policy';
import { productPrices } from '../../../shared/product-pricing';
import { focusField, focusFirstInvalid } from '../../../shared/form-guard';
import { DestroyRef, ElementRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

@Component({
  selector: 'app-admin-order-add',
  imports: [MoneyPipe, CommonModule, ReactiveFormsModule, RouterLink],
  templateUrl: './admin-order-add.html',
  styleUrl: './admin-order-add.css'
})
export class AdminOrderAdd {
  private destroy = inject(DestroyRef);
  private requestKey = crypto.randomUUID();
  private productService = inject(ProductService);
  private memberService = inject(AdminMemberService);
  private orderService = inject(AdminOrderService);
  private router = inject(Router);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private fb = inject(FormBuilder);

  products = signal<any[]>([]);
  private categoryService=inject(CategoryService);
  categories=signal<ProductCategory[]>([]);groups=signal<CategoryGroup[]>([]);
  groupFilter=signal('');categoryFilter=signal('');productSearch=signal('');memberSearch=signal('');
  county=signal('');district=signal('');
  counties=[...new Set(RECIPIENT_AREAS.map(a=>a.county))];
  districts=computed(()=>RECIPIENT_AREAS.filter(a=>a.county===this.county()));
  filteredCategories=computed(()=>this.categories().filter(c=>!this.groupFilter()||String(c.group_id)===this.groupFilter()));
  filteredProducts=computed(()=>{const ids=new Set(this.filteredCategories().map(c=>String(c.id)));const q=this.productSearch().trim().toLowerCase();return this.products().filter(p=>(!this.groupFilter()||ids.has(String(p.category_id)))&&(!this.categoryFilter()||String(p.category_id)===this.categoryFilter())&&(!q||String(p.id)===q.replace(/^#/,'')||p.name.toLowerCase().includes(q)));});
  filteredUsers=computed(()=>{const q=this.memberSearch().trim().toLowerCase();return this.users().filter(u=>!q||String(u.id)===q.replace(/^#/,'')||[u.name,u.email].some(v=>String(v||'').toLowerCase().includes(q)));});
  changeCounty(value:string){this.county.set(value);this.district.set('');}
  changeProductFilter(kind:string,value:string){if(kind==='group'){this.groupFilter.set(value);this.categoryFilter.set('');}else if(kind==='category')this.categoryFilter.set(value);else this.productSearch.set(value);this.orderForm.patchValue({selectedProductId:null});}
  users = signal<any[]>([]);
  items = signal<Array<{ product_id: number; product_name: string; quantity: number; price: number; subtotal: number }>>([]);
  loading = signal(false);
  errorMessage = signal('');

  orderForm = this.fb.group({
    payment_method: ['bank_transfer', Validators.required],
    user_id: [null],
    receiver_name: ['', Validators.required],
    receiver_phone: ['', Validators.required],
    receiver_email: ['', Validators.maxLength(EMAIL_MAX_LENGTH)],
    receiver_address: ['', Validators.required],
    selectedProductId: [null],
    selectedQuantity: [1]
  });

  ngOnInit() {
    this.orderForm.controls.user_id.valueChanges.pipe(takeUntilDestroyed(this.destroy)).subscribe(()=>this.repriceItems());
    this.categoryService.adminList().subscribe({next:r=>this.categories.set(r),error:()=>this.errorMessage.set('分類載入失敗，請重新載入頁面。')});
    this.categoryService.groups(true).subscribe({next:r=>this.groups.set(r),error:()=>this.errorMessage.set('母分類載入失敗，請重新載入頁面。')});
    this.loadUsers();
    this.loadProducts();
  }

  loadUsers() {
    this.memberService.getUsers().subscribe({
      next: (res) => this.users.set(res),
      error: () => this.errorMessage.set('取得會員資料失敗，請稍後再試。')
    });
  }

  loadProducts() {
    this.productService.getProducts().subscribe({
      next: (res) => this.products.set(res),
      error: () => this.errorMessage.set('取得商品資料失敗，請稍後再試。')
    });
  }

  addItem() {
    this.errorMessage.set('');

    const productId = Number(this.orderForm.value.selectedProductId);
    const quantity = Number(this.orderForm.value.selectedQuantity);

    if (!productId || !Number.isSafeInteger(quantity) || quantity <= 0) {
      this.errorMessage.set('請選擇商品並填寫正確數量。');
      return;
    }

    const product = this.filteredProducts().find((item) => Number(item.id) === productId);
    if (!product) {
      this.errorMessage.set('選擇的商品不存在。');
      return;
    }
    const existingQuantity=this.items().find(i=>i.product_id===productId)?.quantity||0;
    if(quantity+existingQuantity>Number(product.stock)){this.errorMessage.set('超過目前可用庫存，請調整數量。');return;}

    this.items.update((current) => {
      const existing = current.find((item) => item.product_id === productId);
      if (existing) {
        existing.quantity += quantity;
        existing.subtotal = Number(multiplyMoney(existing.price, existing.quantity));
        return [...current];
      }

      return [
        ...current,
        {
          product_id: product.id,
          product_name: product.name,
          quantity,
          price: this.unitPrice(product),
          subtotal: Number(multiplyMoney(this.unitPrice(product), quantity))
        }
      ];
    });

    this.orderForm.patchValue({ selectedProductId: null, selectedQuantity: 1 });
  }

  removeItem(index: number) {
    this.items.update((current) => current.filter((_, i) => i !== index));
  }
  unitPrice(product:any){const prices=productPrices(product);return this.orderForm.value.user_id?prices.member:prices.regular;}
  private repriceItems(){this.items.update(rows=>rows.map(item=>{const p=this.products().find(p=>Number(p.id)===Number(item.product_id));const price=p?this.unitPrice(p):item.price;return {...item,price,subtotal:Number(multiplyMoney(price,item.quantity))};}));}

  orderTotal() {
    return Number(sumMoney(this.items().map(item => item.subtotal)));
  }

  /** Takes the admin to the field to fix: the given one, or the first empty/wrong field of the form. */
  private focusField(selector?: string) {
    const root = this.host.nativeElement;
    const el = selector ? root.querySelector<HTMLElement>(selector) : null;
    if (el) focusField(el); else void focusFirstInvalid(root, true);
  }
  createOrder() {
    if (this.loading()) return;
    this.errorMessage.set('');

    if (this.orderForm.invalid) {
      this.errorMessage.set('請填寫完整訂單資料。');
      this.focusField();
      return;
    }

    if (this.items().length === 0) {
      this.errorMessage.set('請至少加入一筆商品。');
      this.focusField('[formControlName="selectedProductId"]');
      return;
    }

    const userId = Number(this.orderForm.value.user_id);
    const receiverName = String(this.orderForm.value.receiver_name).trim();
    const receiverPhone = String(this.orderForm.value.receiver_phone).trim();
    const enteredEmail = this.orderForm.value.receiver_email || '';
    const receiverEmail = enteredEmail ? normalizeEmail(enteredEmail) : '';
    if (enteredEmail && !receiverEmail) {
      this.errorMessage.set('請填寫有效的收件 Email（最多 254 字元）。');
      this.focusField('#order-receiver-email');
      return;
    }
    const area=this.districts().find(a=>a.district===this.district());
    if(!area){this.errorMessage.set('請選擇有效的縣市與鄉鎮市區。');this.focusField(this.county()?'#order-district':'#order-county');return;}
    const detail=String(this.orderForm.value.receiver_address).trim();
    if(!detail){this.errorMessage.set('請填寫詳細地址與門牌。');this.focusField('#order-address');return;}
    const receiverAddress = area.county+area.district+detail;

    if (!receiverName || !receiverPhone || !receiverAddress) {
      this.errorMessage.set('請填寫完整收件人資訊。');
      return;
    }

    this.loading.set(true);

    const payload: any = {
      payment_method: this.orderForm.value.payment_method,
      receiver_name: receiverName,
      receiver_phone: receiverPhone,
      receiver_email: receiverEmail || null,
      receiver_address: receiverAddress,
      items: this.items().map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity
      }))
    };

    if (userId) payload.user_id = userId;

    this.orderService.createOrder(payload, this.requestKey)
      .subscribe({
        next: () => {
          this.router.navigate(['/admin/orders']);
        },
        error: (err) => {
          if (err.status >= 400 && err.status < 500) this.requestKey = crypto.randomUUID();
          const message = err.error?.message || '新增訂單失敗，請稍後再試。';
          this.errorMessage.set(message);
          this.loading.set(false);
        }
      });
  }
}
