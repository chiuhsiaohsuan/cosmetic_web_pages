import { InjectionToken } from '@angular/core';
type LiffSdk={init(o:{liffId:string}):Promise<void>;isLoggedIn():boolean;isInClient():boolean;logout():void;login(o?:{redirectUri:string}):void;getIDToken():string|null};
export interface LiffBookingClient {connect(id:string):Promise<void>;reauthenticate():void;headers():Record<string,string>;}
const identityError=(message:string)=>Object.assign(Error(message),{code:'LIFF_REAUTH_REQUIRED'});
// Untrusted claims are used only for an early rejection and a useful message.
// They never authenticate a user: every accepted token still goes to the server's official verifier.
export function checkLiffToken(token:string|null,channelId:string,now=Date.now()):string {
 if(!token)throw identityError('未取得 LINE 身分授權，請重新登入 LINE；若仍失敗，請確認 LIFF 已啟用 openid 權限。');
 let claims:any;
 try{const parts=token.split('.');if(parts.length!==3||token.length>8192)throw Error();const payload=parts[1].replace(/-/g,'+').replace(/_/g,'/');claims=JSON.parse(atob(payload.padEnd(Math.ceil(payload.length/4)*4,'=')));}catch{throw identityError('LINE 身分憑證無法讀取，請重新登入 LINE。');}
 if(String(claims?.aud)!==channelId)throw identityError('LINE 身分所屬頻道與此預約頁不符，請重新登入 LINE；若仍失敗，需核對 LIFF 所屬頻道。');
 if(!Number.isFinite(claims.exp)||claims.exp*1000<=now)throw identityError('LINE 身分憑證已過期，請重新登入 LINE，官網會員不需登出。');
 if(!Number.isFinite(claims.iat)||claims.iat*1000>now+60000)throw identityError('LINE 身分憑證時間不符，請確認裝置時間後重新登入 LINE。');
 return token;
}
export const LIFF_BOOKING_CLIENT=new InjectionToken<LiffBookingClient>('LIFF_BOOKING_CLIENT',{providedIn:'root',factory:()=>{
 let sdk:LiffSdk|null=null,loading:Promise<LiffSdk>|null=null,channelId='';
 let initialized:Promise<void>|null=null,connecting:Promise<void>|null=null,appId='';
 async function connect(id:string){
   if(!/^\d{5,20}-[A-Za-z0-9_-]+$/.test(id)||(appId&&appId!==id))throw Error('LIFF 設定尚未核准');
   appId=id;
   if(connecting)return connecting;
   connecting=(async()=>{
    // A page shares one SDK load and one successful initialization, including concurrent callers.
    loading??=new Promise<LiffSdk>((resolve,reject)=>{const script=document.createElement('script');script.src='https://static.line-scdn.net/liff/edge/2/sdk.js';script.async=true;
     const timer=setTimeout(()=>{script.remove();reject(Error('LIFF 載入逾時，請重新載入頁面'));},8000);
     script.onload=()=>{clearTimeout(timer);const client=(window as unknown as {liff?:LiffSdk}).liff;if(!client)reject(Error('LIFF 無法載入'));else resolve(client);};script.onerror=()=>{clearTimeout(timer);script.remove();reject(Error('LIFF 無法載入'));};document.head.appendChild(script);
    });
    channelId=id.split('-')[0];
    try{sdk=await loading;}catch{loading=null;throw Error('LIFF 載入失敗，請稍後重新驗證。');}
    initialized??=sdk.init({liffId:id}).catch(()=>{initialized=null;throw Error('LINE 初始化未完成，請稍後重新驗證；官網會員不需登出。');});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([initialized,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('LINE 連線逾時，請稍後重新驗證；官網會員不需登出。')),15000);})]);}finally{clearTimeout(timer);}
    if(!sdk.isLoggedIn()){sdk.login();throw Error('請完成 LINE 登入後重新開啟預約頁');}
    // Briefly wait for a missing SDK token; never retry a rejected token or any backend request.
    let token=sdk.getIDToken();
    for(let i=0;!token&&i<5;i++){await new Promise(resolve=>setTimeout(resolve,150));token=sdk.getIDToken();}
    checkLiffToken(token,channelId);
   })();
   try{await connecting;}finally{connecting=null;}
 }
 return {
  connect,
  reauthenticate(){
   if(!sdk)throw identityError('請先按「驗證 LINE 身分」。');
   if(sdk.isInClient())throw identityError('請關閉 LINE 內的此頁，再從官方帳號的預約連結開啟，以取得新的 LINE 身分。');
   // Clears only the LIFF SDK login; never touches website cookies or member login state.
   sdk.logout();sdk.login({redirectUri:window.location.origin+'/liff/booking'});
  },
  headers(){const token=checkLiffToken(sdk?.getIDToken()??null,channelId);return {'X-Booking-Client':'liff','X-Line-Id-Token':token};},
 };
}});
