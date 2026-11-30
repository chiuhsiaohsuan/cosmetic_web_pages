import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, withInMemoryScrolling, Routes } from '@angular/router';
import { HttpBackend, provideHttpClient } from '@angular/common/http';
import { routes } from './app/app.routes';
import { MEMBER_FEATURES } from './app/member/member-api';
import { BUSINESS_DEMO } from './app/shared/business-divisions';
import { SKU_DEMO_PORT } from './app/shared/sku-demo-port';
import { DemoSkuCatalog } from './demo/sku-catalog';
import { demoHostAllowed } from './demo/host';
import { WebsiteDemoRoot, WebsiteDemoCheckout, WebsiteDemoAdmin, WebsiteDemoPayment } from './demo/website';
import { WebsiteDemoBackend } from './demo/website-backend';
import { DemoPointsMallRoute, DemoAdminPointsMallRoute } from './demo/sku-points-panel';
import { DemoQuestionnaire } from './demo/pages';
// Explicit separate build only; reuse website layouts, services and guards.
function mapDemoRoutes(input:Routes,admin=false):Routes { return input.map(route=>{
 const mapped={...route,children:route.children?mapDemoRoutes(route.children,admin||route.path==='admin'):undefined};
 if(route.path==='points-mall')return {...mapped,loadComponent:undefined,component:admin?DemoAdminPointsMallRoute:DemoPointsMallRoute};
 if(route.path==='payment/:orderId')return {...mapped,loadComponent:undefined,component:WebsiteDemoPayment};
 if(route.path==='points-mall/:productId/confirm')return {...mapped,loadComponent:undefined,component:WebsiteDemoCheckout};
 if(route.path==='points'&&route.loadComponent)return {...mapped,loadComponent:undefined,component:WebsiteDemoAdmin};
 return mapped;
});}
const demoRoutes=mapDemoRoutes(routes);
demoRoutes.unshift({path:'demo/questionnaire',component:DemoQuestionnaire},{path:'demo',redirectTo:'',pathMatch:'full'});
if(!demoHostAllowed(window.location.hostname)) document.body.textContent='主管展示建置僅允許本機使用，已停止載入。';
else bootstrapApplication(WebsiteDemoRoot,{providers:[
  provideRouter(demoRoutes,withInMemoryScrolling({scrollPositionRestoration:'top',anchorScrolling:'enabled'})),
  provideHttpClient(),{provide:HttpBackend,useClass:WebsiteDemoBackend},
  {provide:BUSINESS_DEMO,useValue:true},
  {provide:SKU_DEMO_PORT,useExisting:DemoSkuCatalog},
  {provide:MEMBER_FEATURES,useValue:{profile:true,addresses:true,emailChange:false,orderSnapshots:true}}
]}).catch(()=>{document.body.textContent='展示無法載入，已停止；不會改接正式服務。';});
