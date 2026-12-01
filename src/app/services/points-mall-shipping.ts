import { Injectable, InjectionToken, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { map, throwError } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { PointsService } from './points';

export const POINTS_MALL_SHIPPING_UI = new InjectionToken<boolean>('POINTS_MALL_SHIPPING_UI', {
  providedIn: 'root', factory: () => false,
});
export const POINTS_MALL_WRITE_UI = new InjectionToken<boolean>('POINTS_MALL_WRITE_UI', {providedIn:'root',factory:()=>false});
export type DeliveryCode = 'pelican' | 'post' | 'seven_eleven' | 'family_mart';
export interface DeliveryOption {
  code: DeliveryCode; label: string; fee: string; destination: 'address' | 'store';
  paymentMethod: 'bank_transfer'; paymentRequired: true;
}
export interface ShippingCapabilities {
  policyVersion: string; readEnabled: boolean; lookupEnabled: boolean;
  submissionEnabled: boolean; goodsCash: '0.00'; earnPoints: 0; delivery: DeliveryOption[];
}
export interface StoreRecipient {
  recipientName: string; phone: string; storeId: string; storeName: string; storeAddress: string;
}
export type ShippingRequest = { skuId: string; quantity: number; deliveryCode: DeliveryCode } &
  ({ addressId: string; addressVersion: string; destination?: never } |
   { destination: StoreRecipient; addressId?: never; addressVersion?: never });
export interface ShippingQuote {
  policyVersion: string; pointsEach: number; quantity: number; requiredPoints: number;
  remainingPoints: number | null; sufficientPoints: boolean; cashTopUpAllowed: false;
  goodsCash: '0.00'; cashTotal: string; earnPoints: 0; shipping: DeliveryOption;
  destination: { kind: 'address' | 'store'; recipientName: string; phone: string;
    county?: string; district?: string; postalCode?: string; detail?: string; dataVersion?: string;
    carrier?: DeliveryCode; storeId?: string; storeName?: string; storeAddress?: string };
  confirmationToken: string | null; submissionEnabled: false;
}
const POLICY = 'points-mall-shipping-bank-v1';
const FEES: Record<DeliveryCode, string> = { pelican: '125.00', post: '80.00', seven_eleven: '60.00', family_mart: '60.00' };
function option(v: DeliveryOption): boolean {
  return !!v && Object.hasOwn(FEES, v.code) && v.fee === FEES[v.code] &&
    v.destination === (['pelican', 'post'].includes(v.code) ? 'address' : 'store') &&
    typeof v.label === 'string' && v.label.length > 0 && v.label.length < 50 &&
    v.paymentMethod === 'bank_transfer' && v.paymentRequired === true;
}
function text(v: unknown): v is string { return typeof v === 'string' && v.trim().length > 0 && v.length <= 200; }
export interface ShippingOrder {
  shipment?: {carrierCode:DeliveryCode;trackingNumber:string;shippedAt:string}|null;
  orderId: string; version: string; skuId: string; quantity: number; pointsEach: number; pointsSpent: number;
  policyVersion: string; deliveryCode: DeliveryCode; shippingFee: string;
  shippingPaymentStatus: 'unpaid' | 'paid'; fulfillmentStatus: 'pending' | 'shipped' | 'cancelled';
  destination: ShippingQuote['destination'];
  receipt: { amount: string; bankReceivedAt: string; confirmedAt: string; reference?: string; confirmedBy?: string } | null;
  cancellation: { reason: string; restoredPoints: number; expiredPoints: number; cancelledAt: string } | null;
  refundReviewRequired: boolean; submissionEnabled: false;
}
export type ShippingAdminAction = 'confirm_payment' | 'ship';
export interface ShippingLookup {
  status: 'committed' | 'not_found'; retryAllowed: false;
  result?: { orderId: string; version: string; shippingPaymentStatus: 'unpaid' | 'paid'; fulfillmentStatus: 'pending' | 'shipped' | 'cancelled' };
}
const integerId = (v: unknown, max = 18446744073709551615n): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= max;
const utc = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export function validateShippingOrder(v: ShippingOrder, expectedId: string,admin=true): ShippingOrder {
  if(v?.shipment&&(v.fulfillmentStatus!=='shipped'||v.shipment.carrierCode!==v.deliveryCode||!text(v.shipment.trackingNumber)||v.shipment.trackingNumber.length>100||!utc(v.shipment.shippedAt)))throw Error('Invalid shipping tracking');
  if (!v || v.orderId !== expectedId || !integerId(v.orderId, 2147483647n) || !integerId(v.skuId, 2147483647n) ||
      !integerId(v.version) || v.policyVersion !== POLICY || v.submissionEnabled !== false ||
      !Object.hasOwn(FEES, v.deliveryCode) || v.shippingFee !== FEES[v.deliveryCode] ||
      !Number.isSafeInteger(v.quantity) || v.quantity < 1 || v.quantity > 99 ||
      !Number.isSafeInteger(v.pointsEach) || v.pointsEach < 1 || !Number.isSafeInteger(v.pointsSpent) ||
      BigInt(v.pointsEach) * BigInt(v.quantity) !== BigInt(v.pointsSpent) ||
      !['unpaid','paid'].includes(v.shippingPaymentStatus) || !['pending','shipped','cancelled'].includes(v.fulfillmentStatus) ||
      (v.fulfillmentStatus === 'shipped' && v.shippingPaymentStatus !== 'paid')) throw Error('Invalid points shipping order');
  const d = v.destination, kind = ['pelican','post'].includes(v.deliveryCode) ? 'address' : 'store';
  if (!d || d.kind !== kind || !text(d.recipientName) || !text(d.phone) ||
      (kind === 'address' ? ![d.county,d.district,d.postalCode,d.detail,d.dataVersion].every(text) :
        d.carrier !== v.deliveryCode || ![d.storeId,d.storeName,d.storeAddress].every(text))) throw Error('Invalid shipping order recipient');
  const r = v.receipt, c = v.cancellation;
  if (v.shippingPaymentStatus === 'paid' ? !r || r.amount !== v.shippingFee || !utc(r.bankReceivedAt) || !utc(r.confirmedAt) ||
      r.bankReceivedAt > r.confirmedAt || (admin? !text(r.reference) || !integerId(r.confirmedBy, 2147483647n):Object.hasOwn(r,'reference')||Object.hasOwn(r,'confirmedBy')) : r !== null)
    throw Error('Invalid shipping receipt');
  if (v.fulfillmentStatus === 'cancelled' ? !c || !text(c.reason) || !utc(c.cancelledAt) ||
      ![c.restoredPoints,c.expiredPoints].every(n => Number.isSafeInteger(n) && n >= 0) ||
      c.restoredPoints + c.expiredPoints !== v.pointsSpent : c !== null) throw Error('Invalid shipping cancellation');
  if (v.refundReviewRequired !== (v.fulfillmentStatus === 'cancelled' && v.shippingPaymentStatus === 'paid'))
    throw Error('Invalid shipping refund review');
  return v;
}
export function validateShippingLookup(v: ShippingLookup, action: ShippingAdminAction): ShippingLookup {
  if (!v || v.retryAllowed !== false || !['committed','not_found'].includes(v.status)) throw Error('Invalid shipping lookup');
  if (v.status === 'not_found') { if (v.result !== undefined) throw Error('Invalid empty lookup'); return v; }
  const r = v.result;
  if (!r || !integerId(r.orderId, 2147483647n) || !integerId(r.version) || r.shippingPaymentStatus !== 'paid' ||
      r.fulfillmentStatus !== (action === 'ship' ? 'shipped' : 'pending')) throw Error('Invalid shipping committed result');
  return v;
}
export function validateShippingCapabilities(v: ShippingCapabilities,allowWrites=false): ShippingCapabilities {
  if (!v || v.policyVersion !== POLICY || typeof v.readEnabled !== 'boolean' || typeof v.lookupEnabled !== 'boolean' ||
      typeof v.submissionEnabled!=='boolean' || (v.submissionEnabled&&(!allowWrites||!v.readEnabled||!v.lookupEnabled)) || v.goodsCash !== '0.00' || v.earnPoints !== 0 ||
      !Array.isArray(v.delivery) || v.delivery.length !== 4 || !v.delivery.every(option) ||
      new Set(v.delivery.map(d => d.code)).size !== 4) throw Error('Invalid points shipping capabilities');
  return v;
}
// Bootstrap only: a missing or malformed backend capability keeps both UI gates closed.
export function shippingFeatures(value: unknown): {read: boolean; write: boolean} {
  try {
    const cap=validateShippingCapabilities(value as ShippingCapabilities,true);
    return {read:cap.readEnabled,write:cap.readEnabled&&cap.lookupEnabled&&cap.submissionEnabled};
  } catch { return {read:false,write:false}; }
}
export function validateShippingQuote(v: ShippingQuote, request: ShippingRequest): ShippingQuote {
  if (!v || v.policyVersion !== POLICY || v.submissionEnabled !== false || !option(v.shipping) ||
      v.shipping.code !== request.deliveryCode || v.quantity !== request.quantity ||
      !Number.isSafeInteger(v.pointsEach) || v.pointsEach < 1 || !Number.isSafeInteger(v.quantity) || v.quantity < 1 ||
      !Number.isSafeInteger(v.requiredPoints) || BigInt(v.pointsEach) * BigInt(v.quantity) !== BigInt(v.requiredPoints) ||
      typeof v.sufficientPoints !== 'boolean' || v.cashTopUpAllowed !== false || v.goodsCash !== '0.00' ||
      v.earnPoints !== 0 || v.cashTotal !== v.shipping.fee ||
      (v.sufficientPoints ? !Number.isSafeInteger(v.remainingPoints) || v.remainingPoints! < 0 : v.remainingPoints !== null) ||
      (v.sufficientPoints ? typeof v.confirmationToken !== 'string' || !/^[\w-]{60,16000}$/.test(v.confirmationToken) : v.confirmationToken !== null))
    throw Error('Invalid points shipping quote');
  const d = v.destination;
  if (!d || d.kind !== v.shipping.destination || !text(d.recipientName) || !text(d.phone) ||
      (d.kind === 'address' ? ![d.county,d.district,d.postalCode,d.detail,d.dataVersion].every(text) :
        d.carrier !== request.deliveryCode || ![d.storeId,d.storeName,d.storeAddress].every(text)))
    throw Error('Invalid shipping recipient');
  if ('destination' in request && request.destination &&
      Object.entries(request.destination).some(([key, value]) => d[key as keyof typeof d] !==
        (key === 'phone' ? value.trim().replace(/[\s()-]/g, '') : value.trim())))
    throw Error('Shipping recipient changed');
  return v;
}
@Injectable({ providedIn: 'root' })
export class PointsMallShippingApi {
  readonly writes=inject(POINTS_MALL_WRITE_UI);
  private http = inject(HttpClient);
  private points = inject(PointsService);
  capabilities() {
    return this.points.scoped(this.http.get<ShippingCapabilities>(environment.apiUrl + '/points-mall/shipping-capabilities',
      { withCredentials: true }).pipe(map(v=>validateShippingCapabilities(v,this.writes===true))));
  }
  quote(request: ShippingRequest) {
    return this.points.scoped(this.http.post<ShippingQuote>(environment.apiUrl + '/member/points/mall/quote', request,
      { withCredentials: true }).pipe(map(v => validateShippingQuote(v, request))));
  }
  adminOrder(orderId: string) {
    if (!integerId(orderId, 2147483647n)) return throwError(() => Error('Invalid order identifier'));
    return this.points.scoped(this.http.get<ShippingOrder>(environment.apiUrl + '/admin/points/mall/orders/' + orderId,
      { withCredentials: true }).pipe(map(v => validateShippingOrder(v, orderId))));
  }
  adminLookup(action: ShippingAdminAction, key: string) {
    if (!['confirm_payment','ship'].includes(action) || !/^[a-zA-Z0-9-]{16,100}$/.test(key))
      return throwError(() => Error('Invalid original request key'));
    return this.points.scoped(this.http.get<ShippingLookup>(environment.apiUrl + '/admin/points/mall/' + action + '/by-request/' + encodeURIComponent(key),
      { withCredentials: true }).pipe(map(v => validateShippingLookup(v, action))));
  }
  adminCommand(action:ShippingAdminAction,orderId:string,body:Record<string,unknown>,key:string){
    if(this.writes!==true||!['confirm_payment','ship'].includes(action)||!integerId(orderId,2147483647n)||!integerId(body['expectedVersion'])||!validKey(key))return throwError(()=>Error('Points admin submission is not approved'));
    const version=String(BigInt(body['expectedVersion'])+1n);
    return this.points.scoped(this.http.post<NonNullable<ShippingLookup['result']>>(environment.apiUrl+'/admin/points/mall/orders/'+orderId+'/'+(action==='ship'?'ship':'confirm-payment'),body,
      {withCredentials:true,headers:{'Idempotency-Key':key}}).pipe(map(v=>{
        validateShippingLookup({status:'committed',retryAllowed:false,result:v},action);
        if(v.orderId!==orderId||v.version!==version)throw Error('Unconfirmed points admin result');return v;
      })));
  }
  memberOrder(orderId:string){
    if(!integerId(orderId,2147483647n))return throwError(()=>Error('Invalid order identifier'));
    return this.points.scoped(this.http.get<ShippingOrder>(environment.apiUrl+'/member/points/mall/orders/'+orderId,{withCredentials:true}).pipe(map(v=>validateShippingOrder(v,orderId,false))));
  }
  cancel(order:ShippingOrder,reason:string,key:string){
    if(this.writes!==true||order.fulfillmentStatus!=='pending'||!validKey(key))return throwError(()=>Error('Cancellation is not approved'));
    return this.points.scoped(this.http.post<ShippingCancellationReceipt>(environment.apiUrl+'/member/points/mall/orders/'+order.orderId+'/cancel',{expectedVersion:order.version,reason},{withCredentials:true,headers:{'Idempotency-Key':key}}).pipe(map(v=>validateCancellationReceipt(v,order))));
  }
  cancellationLookup(key:string,order:ShippingOrder){
    if(!validKey(key))return throwError(()=>Error('Invalid original request key'));
    return this.points.scoped(this.http.get<{status:'committed'|'not_found';retryAllowed:false;result?:ShippingCancellationReceipt}>(environment.apiUrl+'/member/points/mall/cancel/by-request/'+encodeURIComponent(key),{withCredentials:true}).pipe(map(v=>{
      if(!v||v.retryAllowed!==false||!['committed','not_found'].includes(v.status)||v.status==='not_found'&&v.result!==undefined)throw Error('Invalid cancellation lookup');
      if(v.status==='committed')validateCancellationReceipt(v.result!,order);return v;
    })));
  }
  redeem(request:ShippingRequest,quote:ShippingQuote,key:string){
    if(this.writes!==true||!validKey(key)||!quote.sufficientPoints||!quote.confirmationToken)return throwError(()=>Error('Points submission is not approved'));
    return this.points.scoped(this.http.post<ShippingRedemptionReceipt>(environment.apiUrl+'/member/points/mall/redemptions',
      {request,confirmationToken:quote.confirmationToken},{withCredentials:true,headers:{'Idempotency-Key':key}}).pipe(map(v=>validateRedemptionReceipt(v,quote))));
  }
  redemptionLookup(key:string,quote:ShippingQuote){
    if(!validKey(key))return throwError(()=>Error('Invalid original request key'));
    return this.points.scoped(this.http.get<{status:'committed'|'not_found';retryAllowed:false;result?:ShippingRedemptionReceipt}>(environment.apiUrl+'/member/points/mall/redeem/by-request/'+encodeURIComponent(key),{withCredentials:true}).pipe(map(v=>{
      if(!v||v.retryAllowed!==false||!['committed','not_found'].includes(v.status)||v.status==='not_found'&&v.result!==undefined)throw Error('Invalid original result');
      if(v.status==='committed')validateRedemptionReceipt(v.result!,quote);return v;
    })));
  }
}
const validKey=(key:string)=>typeof key==='string'&&/^[a-zA-Z0-9-]{16,100}$/.test(key);
export interface ShippingRedemptionReceipt {orderId:string;version:string;pointsSpent:number;shippingFee:string;shippingPaymentStatus:'unpaid';fulfillmentStatus:'pending';replayed?:boolean;}
export function validateRedemptionReceipt(v:ShippingRedemptionReceipt,quote:ShippingQuote):ShippingRedemptionReceipt{
 if(!v||!integerId(v.orderId,2147483647n)||v.version!=='1'||v.pointsSpent!==quote.requiredPoints||v.shippingFee!==quote.cashTotal||v.shippingPaymentStatus!=='unpaid'||v.fulfillmentStatus!=='pending'||v.replayed!==undefined&&typeof v.replayed!=='boolean')throw Error('Unconfirmed redemption result');return v;
}
export interface ShippingCancellationReceipt {orderId:string;version:string;shippingPaymentStatus:'paid'|'unpaid';fulfillmentStatus:'cancelled';reason:string;restoredPoints:number;expiredPoints:number;refundReviewRequired:boolean;}
export function validateCancellationReceipt(v:ShippingCancellationReceipt,order:ShippingOrder):ShippingCancellationReceipt{
 if(!v||v.orderId!==order.orderId||v.version!==String(BigInt(order.version)+1n)||!integerId(v.version)||v.fulfillmentStatus!=='cancelled'||v.shippingPaymentStatus!==order.shippingPaymentStatus||!text(v.reason)||![v.restoredPoints,v.expiredPoints].every(n=>Number.isSafeInteger(n)&&n>=0)||BigInt(v.restoredPoints)+BigInt(v.expiredPoints)!==BigInt(order.pointsSpent)||v.refundReviewRequired!==(order.shippingPaymentStatus==='paid'))throw Error('Unconfirmed cancellation result');return v;
}
