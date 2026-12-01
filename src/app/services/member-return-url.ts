// Explicit local destinations only; never accept an external or protocol-relative return URL.
export function memberReturnUrl(raw:string|null):string|null {
 if(!raw||!raw.startsWith('/')||raw.startsWith('//')||/[\\\x00-\x20]/.test(raw))return null;
 const url=new URL(raw,'https://member.invalid');
 const paths=['/services','/cart','/member/profile','/member/booking','/liff/booking','/liff/member','/member/skin-records','/member/points','/member/notifications','/member/points/redemptions','/member/points/redemptions/result','/orders','/checkout','/points-mall'];
 if(url.origin!=='https://member.invalid'||(!paths.includes(url.pathname)&&!/^\/services\/[1-9]\d{0,19}$/.test(url.pathname)&&!/^\/points-mall\/[1-9]\d{0,19}\/confirm$/.test(url.pathname)))return null;
 const query=new URLSearchParams();
 for(const [name,value] of url.searchParams){if(name==='orderId'&&/^[1-9]\d{0,19}$/.test(value))query.set(name,value);if(name==='requestKey'&&/^[a-zA-Z0-9-]{16,100}$/.test(value))query.set(name,value);}
 return url.pathname+(query.size?'?'+query.toString():'');
}
