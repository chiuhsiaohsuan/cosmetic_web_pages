// Explicit release build only. No UI capability is enabled without the backend contract.
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { MEMBER_FEATURES } from './app/member/member-api';
import { environment } from './enviroments/enviroment';
import { COMMERCE_RELEASE_UI, commerceReleaseReady } from './app/commerce/commerce-features';
import { POINTS_MALL_SHIPPING_UI, POINTS_MALL_WRITE_UI, shippingFeatures } from './app/services/points-mall-shipping';
import { POINTS_MALL_REFUND_CASES_UI, refundCaseFeatures } from './app/services/points-mall-refund-cases';
async function main() {
  const response = await fetch(environment.apiUrl + '/commerce/capabilities', { credentials: 'include', redirect: 'error' });
  if (!response.ok) throw Error('新版功能尚未準備完成');
  const cap = await response.json();
  if (!commerceReleaseReady(cap)) throw Error('新版上線政策尚未啟用');
  let mall={read:false,write:false};
  if (cap.legacyMallShipping === true) try {
    const result=await fetch(environment.apiUrl+'/points-mall/shipping-capabilities',{
      credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),
    });
    if(result.ok)mall=shippingFeatures(await result.json());
  } catch { /* Optional mall capability failure must not prevent the rest of the site loading. */ }
  let refundCases=false;
  if (cap.legacyMallRefundCases === true) try {
    const result=await fetch(environment.apiUrl+'/points/mall/refund-cases/capabilities',{
      credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),
    });
    if(result.ok)refundCases=refundCaseFeatures(await result.json()).enabled;
  } catch { /* Optional case capability failure keeps its route closed. */ }
  await bootstrapApplication(App, { ...appConfig, providers: [...appConfig.providers,
    {provide:POINTS_MALL_SHIPPING_UI,useValue:mall.read},
    {provide:POINTS_MALL_WRITE_UI,useValue:mall.write},
    {provide:POINTS_MALL_REFUND_CASES_UI,useValue:refundCases},
    { provide: COMMERCE_RELEASE_UI, useValue: true }, { provide: MEMBER_FEATURES, useValue: { profile: cap.profile === true, addresses: cap.addresses === true, emailChange: cap.emailChange === true, orderSnapshots: true } }] });
}
main().catch(() => { const host = document.querySelector('app-root'); if (host) host.textContent = '新版網站尚未準備完成，請稍後再試或聯繫客服。'; });
