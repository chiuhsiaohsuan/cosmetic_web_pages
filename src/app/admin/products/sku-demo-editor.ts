import { fadingNotice } from '../admin-notice';
import { Component, inject, signal, input, OnDestroy } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { SKU_DEMO_PORT, FamilyDraft, SkuDraft } from '../../shared/sku-demo-port';
import { SkuDemoScenarios } from '../../shared/sku-demo-scenarios';
import { ProductService } from '../../services/product';
import { AdminState } from '../admin-state';
import { ProductLayoutEditor } from './product-layout-editor';
import { newProductLayout } from '../../shared/product-content';
import { BUSINESS_DIVISIONS, divisionFor } from '../../shared/business-divisions';
@Component({selector:'app-sku-demo-editor',imports:[FormsModule,RouterLink,AdminState,SkuDemoScenarios,ProductLayoutEditor],templateUrl:'./sku-demo-editor.html',styleUrl:'./sku-demo-editor.css'})
export class SkuDemoEditor implements OnDestroy {
  private readonly dialog = dialogs;
 port=inject(SKU_DEMO_PORT);api=inject(ProductService);private route=inject(ActivatedRoute);draft:FamilyDraft|null=null;
 embedded=input(false);createMode=input(false);initialDivision=input('beauty');divisions=BUSINESS_DIVISIONS;private savedId=0;
 error=signal('');message=fadingNotice();private destroyed=false;
 private baseline='';
 async canLeave(){return !this.draft||JSON.stringify(this.draft)===this.baseline||this.dialog.confirm('尚有未套用的規格變更，確定離開？',{okText:'離開',cancelText:'留在此頁'});}
 ngOnInit(){this.read();}ngOnDestroy(){this.destroyed=true;}
 read(){this.draft=null;this.error.set('');this.message.set('');if(!this.port)return;try{this.draft=this.createMode()&&!this.savedId?{id:0,name:'',description:'',image:'demo-701.svg',contentLayout:newProductLayout(),division:divisionFor(this.initialDivision())?this.initialDivision():'beauty',category:'',skus:[{id:null,code:'',label:'',price:0,memberPrice:0,stock:0,active:false,image:''}]}:this.port.load(this.savedId||Number(this.route.snapshot.paramMap.get('id')));this.baseline=JSON.stringify(this.draft);}catch(e){this.error.set(e instanceof Error?e.message:'讀取展示失敗');}}
 changeDivision(value:string){if(this.draft?.id===0){this.draft.division=value;this.draft.categoryId=undefined;}}
 divisionName(value:string){return divisionFor(value)?.adminName||'未歸屬';}
 add(){this.draft?.skus.push({id:null,code:'',label:'',price:0,memberPrice:0,stock:0,active:false,image:''});}
 remove(row:SkuDraft){if(row.id===null&&this.draft)this.draft.skus=this.draft.skus.filter(s=>s!==row);}
 save(){if(!this.draft||!this.port)return;this.message.set('');try{this.savedId=this.port.save(this.draft);this.read();this.message.set('已更新本分頁的合成展示資料；不是正式商品儲存或政策核准。');}catch(e){this.error.set(e instanceof Error?e.message:'展示更新失敗');}}
 previewId(){return this.draft?.skus.find(s=>s.id&&s.active&&s.stock>0)?.id||this.draft?.skus.find(s=>s.id&&s.active)?.id;}
 image(event:Event,row?:SkuDraft){const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024){this.error.set('圖片限 PNG / JPEG / WebP，最多 5 MiB');return;}const reader=new FileReader();reader.onload=()=>{if(this.destroyed||!this.draft)return;if(row)row.image=String(reader.result);else this.draft.image=String(reader.result);this.error.set('');};reader.readAsDataURL(file);}
}
