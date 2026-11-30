import { TestBed } from '@angular/core/testing';
import { checkLiffToken, LIFF_BOOKING_CLIENT } from './liff-booking-client';

describe('LIFF identity renewal (isolated SDK)',()=>{
 const channel='2012073444',at=1800000000000;
 const token=(patch:any={})=>'fixture.'+btoa(JSON.stringify({aud:channel,exp:at/1000+3600,iat:at/1000,...patch})).replace(/=/g,'')+'.signature';
 afterEach(()=>{vi.restoreAllMocks();delete (window as any).liff;});
 it('passes a locally plausible token through without claiming it is authenticated',()=>{
  const t=token();expect(checkLiffToken(t,channel,at)).toBe(t);
 });
 it.each([
  {value:null,message:'未取得'},
  {value:'malformed',message:'無法讀取'},
  {value:token({exp:at/1000}),message:'已過期'},
  {value:token({aud:'9999999999'}),message:'頻道'},
  {value:token({iat:at/1000+120}),message:'時間不符'},
 ])('rejects $message without exposing a token',({value,message})=>{
  try{checkLiffToken(value,channel,at);throw Error('expected rejection');}catch(e:any){expect(e.code).toBe('LIFF_REAUTH_REQUIRED');expect(e.message).toContain(message);if(value)expect(e.message).not.toContain(value);}
 });
 async function client(inClient:boolean,patch:any={}){
  TestBed.configureTestingModule({});
  const sdk={init:vi.fn(async()=>{}),isLoggedIn:()=>true,isInClient:()=>inClient,logout:vi.fn(),login:vi.fn(),getIDToken:()=>token({exp:Date.now()/1000+3600,iat:Date.now()/1000})};
  Object.assign(sdk,patch);(window as any).liff=sdk;
  vi.spyOn(document.head,'appendChild').mockImplementation(((script:HTMLScriptElement)=>{queueMicrotask(()=>script.onload?.(new Event('load')));return script;}) as any);
  const c=TestBed.inject(LIFF_BOOKING_CLIENT);await c.connect(channel+'-QGPGCgq4');return {c,sdk};
 }
 it('explicit external-browser renewal logs out only the LINE SDK and returns to the fixed booking page',async()=>{
  const {c,sdk}=await client(false);c.reauthenticate();
  expect(sdk.logout).toHaveBeenCalledTimes(1);
  expect(sdk.login).toHaveBeenCalledWith({redirectUri:window.location.origin+'/liff/booking'});
 });
 it('never forces unsupported logout/login in the LIFF browser',async()=>{
  const {c,sdk}=await client(true);
  expect(()=>c.reauthenticate()).toThrow('請關閉 LINE');
  expect(sdk.logout).not.toHaveBeenCalled();expect(sdk.login).not.toHaveBeenCalled();
 });
 it('repeated verification reuses successful initialization without reloading the SDK',async()=>{
  const {c,sdk}=await client(false);await Promise.all([c.connect(channel+'-QGPGCgq4'),c.connect(channel+'-QGPGCgq4')]);
  expect(sdk.init).toHaveBeenCalledTimes(1);expect(document.head.appendChild).toHaveBeenCalledTimes(1);
 });
 it('one click waits for a briefly missing SDK token without another initialization',async()=>{
  const getIDToken=vi.fn().mockReturnValueOnce(null).mockImplementation(()=>token({exp:Date.now()/1000+3600,iat:Date.now()/1000}));
  const {sdk}=await client(false,{getIDToken});expect(sdk.init).toHaveBeenCalledTimes(1);expect(getIDToken).toHaveBeenCalledTimes(2);
 });
 it('concurrent callers wait for the same unfinished initialization',async()=>{
  let complete!:()=>void;
  const init=vi.fn(()=>new Promise<void>(resolve=>complete=resolve));
  const first=client(false,{init});
  while(!complete)await Promise.resolve();
  const c=TestBed.inject(LIFF_BOOKING_CLIENT),second=c.connect(channel+'-QGPGCgq4');
  expect(init).toHaveBeenCalledTimes(1);complete();await first;await second;
  expect(init).toHaveBeenCalledTimes(1);
 });
});
