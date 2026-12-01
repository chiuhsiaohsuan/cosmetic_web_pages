import { parseMoneyToCents } from './money';
import { productPrices } from './product-pricing';
export interface CatalogPrice {
  regularMin:number;regularMax:number;memberMin:number;memberMax:number;
  regularFrom:boolean;memberFrom:boolean;range:boolean;showMember:boolean;
  available:boolean;basisId:string;
}
export function publicVariant(p:any){return (!p.status||p.status==='active')&&(!p.catalog_visibility||p.catalog_visibility==='public')&&(!p.fulfillment_type||p.fulfillment_type==='physical');}
export function reliablePrice(p:any){try{parseMoneyToCents(p?.regular_price??p?.price);return true;}catch{return false;}}
export function stockQuantity(p:any):number|null{const raw=p?.stock;return (typeof raw==='number'||typeof raw==='string'&&/^\d+$/.test(raw))&&Number.isSafeInteger(Number(raw))&&Number(raw)>=0?Number(raw):null;}
export function saleableVariant(p:any){return publicVariant(p)&&!p.demo_sale_blocked&&(stockQuantity(p)||0)>0&&reliablePrice(p);}
/** Presentation only. Never overwrites a SKU's price/stock or computes checkout totals. */
function compare(a:unknown,b:unknown){const x=parseMoneyToCents(a),y=parseMoneyToCents(b);return x<y?-1:x>y?1:0;}
export function catalogPrice(rows:any[]):{basis:any;summary:CatalogPrice}|null {
  const available=rows.filter(saleableVariant);
  const fallback=rows.find(p=>publicVariant(p)&&reliablePrice(p));
  const source=available.length?available:fallback?[fallback]:[];
  if(!source.length)return null;
  const sorted=[...source].sort((a,b)=>compare(productPrices(a).regular,productPrices(b).regular)||compare(productPrices(a).member,productPrices(b).member));
  const basis=sorted[0],prices=source.map(productPrices),regularMin=Math.min(...prices.map(p=>p.regular)),regularMax=Math.max(...prices.map(p=>p.regular)),memberMin=Math.min(...prices.map(p=>p.member)),memberMax=Math.max(...prices.map(p=>p.member));
  const range=productPrices(basis).member!==memberMin;
  return {basis,summary:{regularMin,regularMax,memberMin,memberMax,range,regularFrom:!range&&regularMin!==regularMax,memberFrom:!range&&memberMin!==memberMax,showMember:prices.some(p=>p.member<p.regular),available:available.length>0,basisId:String(basis.id)}};
}
