// POINTS_EXECUTIVE_DEMO_ONLY: never import this file from the normal application.
export const DEMO_POLICY = Object.freeze({ event:'order_completed',perAmount:100,earnPoints:1,minAmount:0,maturityDays:7,expiryMonths:12,reminderDays:[30,7],shipping:'free',perOrderLimit:2 });
export const DEMO_FIXTURES = Object.freeze({marker:'DEMO-POINTS-SYNTHETIC-ONLY',memberId:1000,memberName:'合成展示會員',completedAt:'2026-01-10T00:00:00+08:00',catalogStarts:'2026-01-01',catalogEnds:'2027-01-01',purchaseAmount:10000,poorPurchaseAmount:2000,
 products:[{id:'701',name:'保濕修護展示禮盒',points:40,stock:4},{id:'702',name:'日常呵護展示組',points:60,stock:3}],
 addresses:[{id:'1',name:'展示收件人甲',text:'合成地址 A｜展示市模擬區展示路 1 號'},{id:'2',name:'展示收件人乙',text:'合成地址 B｜展示市模擬區展示路 2 號'}] });
export const DEMO_SCENARIOS = [
 {id:'normal',name:'正常消費賺點',step:0},{id:'pending',name:'待生效點數',step:2},{id:'poor',name:'點數不足',step:6},{id:'expiring',name:'點數即將到期',step:4},{id:'stock',name:'商城商品缺貨',step:6},{id:'redeem',name:'正常免運兌換模擬',step:6},{id:'unknown',name:'結果不明，查原請求鍵',step:6},{id:'shipping',name:'配送及訂單查詢',step:8},{id:'audit',name:'管理員對帳差異',step:9},{id:'refund',name:'取消退款，客服受理',step:8}
] as const;
export type Scenario = typeof DEMO_SCENARIOS[number]['id'];
export const DEMO_STEPS=['一般購物','預計獲點','待生效','點數可用','到期提醒與紀錄','點數商城','數量與收件確認','兌換結果','訂單與配送','後台檢視'];
