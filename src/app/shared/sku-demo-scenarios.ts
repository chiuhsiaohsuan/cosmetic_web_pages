import { Component, inject, input, output, signal, computed } from '@angular/core';
import { SKU_DEMO_PORT } from './sku-demo-port';
@Component({selector:'app-sku-demo-scenarios',template:`
 @if(port&&(familyId()===901||familyId()===902)){
 <aside class="sku-scenarios"><label for="sku-demo-scenario">規格互動展示（僅合成資料）</label><select id="sku-demo-scenario" [value]="selected()" (change)="choose($any($event.target).value)">
 @for(s of scenarios;track s.id){<option [value]="s.id" [selected]="selected()===s.id" [disabled]="s.id==='custom'">{{s.name}}</option>}</select><small>不連接正式訂單或庫存；重新整理會還原合成資料。</small>@if(error()){<p role="alert">{{error()}}</p>}</aside>
 }`,styles:[`.sku-scenarios{display:flex;align-items:center;flex-wrap:wrap;gap:12px;max-width:1180px;margin:24px auto;padding:16px 24px;border:1px solid #dbe3d5;border-radius:8px;background:#f0f3eb;color:#405844;font-size:13px}.sku-scenarios select{min-height:44px;padding:8px 12px;border:1px solid #bdcbb5;border-radius:6px;background:#fff;max-width:100%;font:inherit}.sku-scenarios small{line-height:1.7}.sku-scenarios p{width:100%;margin:0}@media(max-width:600px){.sku-scenarios{margin:16px;display:grid;padding:16px}}`]})
export class SkuDemoScenarios {
 port=inject(SKU_DEMO_PORT);familyId=input(0);changed=output<void>();selected=computed(()=>this.port?.currentScenario?.()||'different');error=signal('');
 scenarios=[{id:'different',name:'30ml / 200ml 不同價'},{id:'same',name:'多規格同價'},{id:'single',name:'單一規格'},{id:'soldout',name:'200ml 缺貨'},{id:'long',name:'長規格名稱'},{id:'crossed',name:'一般 / 會員最低價不同 SKU'},{id:'inactive',name:'200ml 停用'},{id:'error',name:'規格讀取錯誤'},{id:'custom',name:'自訂展示設定'}];
 choose(name:string){try{this.port?.scenario(name);this.error.set('');this.changed.emit();}catch(e){this.error.set(e instanceof Error?e.message:'無法切換展示');}}
}
