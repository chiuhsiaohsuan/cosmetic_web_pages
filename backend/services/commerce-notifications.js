'use strict';
const crypto=require('node:crypto'),P=require('./commerce-policy');
const TEMPLATES={order_created:'已收到訂單，請於當日付款期限前匯款。',payment_confirmed:'已確認收款，可至會員中心查詢訂單。',shipment_dispatched:'訂單已出貨，可至訂單明細查詢配送資料。',shipment_updated:'配送資料已更新，請至訂單明細查詢。',order_cancelled:'訂單已取消，取消不代表已完成退款。',points_pending:'本筆點數待生效，訂單完成滿七天且無退款處理時可使用。',points_available:'點數已生效，有效期限一年。',points_expiring_30:'部分點數將於三十天內到期。',points_expiring_7:'部分點數將於七天內到期。',points_recovered:'退款對應點數已回收；不足部分列為待補點數。',email_changed:'會員信箱已變更，若非本人操作請聯繫客服。',appointment_confirmed:'療程預約已確認，請至會員中心核對時間。',appointment_cancelled:'療程預約已取消，請透過官方 LINE 聯繫重新安排。',appointment_reminder:'您有即將開始的療程，請至會員中心確認預約時間。',refund_requested:'已收到退款申請，相關點數與療程預約將暫停處理。',refund_approved:'已登錄退款完成，請至會員中心查看。',refund_rejected:'退款申請審核完成，請聯繫客服了解結果。'};
TEMPLATES.payment_report_rejected='付款回報尚未核對成功，請確認資料或聯繫客服。';
TEMPLATES.booking_request_received='已收到療程預約申請，尚待確認；暫占期限請至會員中心查看。';
TEMPLATES.booking_request_rejected='療程預約申請未獲確認，請至會員中心查看或聯繫客服。';
TEMPLATES.booking_request_cancelled='療程預約申請已取消，暫占容量已釋放。';
TEMPLATES.redemption_dispatched='兌換商品已交寄，可至兌換紀錄查看配送資料。';
TEMPLATES.redemption_updated='兌換商品的配送狀態已更新，請至兌換紀錄查看。';
TEMPLATES.redemption_store_closed='兌換商品的取件門市已關轉，請至兌換紀錄重新選擇取件門市。';
TEMPLATES.pickup_store_closed='訂單的取件門市已關轉，請至訂單明細重新選擇取件門市。';
TEMPLATES.points_debt_settled='本次生效點數已優先抵扣待補點數，沒有新增可使用餘額；請至點數紀錄查看。';
// Short headings for the member's 通知 list; the full sentence stays the summary (they used to repeat each other).
const TITLES={"order_created":"已收到訂單","payment_confirmed":"已確認收款","payment_report_rejected":"付款回報未核對成功","shipment_dispatched":"訂單已出貨","shipment_updated":"配送資料已更新","order_cancelled":"訂單已取消","points_pending":"點數待生效","points_available":"點數已生效","points_expiring_30":"點數將於 30 天內到期","points_expiring_7":"點數將於 7 天內到期","points_recovered":"點數已回收","points_debt_settled":"點數已抵扣待補點數","email_changed":"會員信箱已變更","appointment_confirmed":"療程預約已確認","appointment_cancelled":"療程預約已取消","appointment_reminder":"療程即將開始","booking_request_received":"已收到預約申請","booking_request_rejected":"預約申請未獲確認","booking_request_cancelled":"預約申請已取消","refund_requested":"已收到退款申請","refund_approved":"退款已完成","refund_rejected":"退款申請審核完成"};
const notificationTitle=(kind)=>TITLES[kind]||TEMPLATES[kind].slice(0,100);
function notificationText(kind,details={}){
 const base=TEMPLATES[kind];
 if(kind==='price_drop'&&typeof details.productName==='string'&&details.productName&&/^[1-9][0-9,]{0,12}$/.test(String(details.price||'')))return '您收藏的「'+details.productName.slice(0,80)+'」降價了，現在 NT$ '+details.price+' 起，數量與優惠期間有限，歡迎選購。';
 if(kind==='restock_available'&&typeof details.productName==='string'&&details.productName)return '您登記到貨通知的「'+details.productName.slice(0,80)+'」已補貨，數量有限，歡迎選購。';
 // 療程後續關懷 (088): the treatment's name (and sessions left / days) when known.
 const treatment=typeof details.productName==='string'&&details.productName?'「'+details.productName.slice(0,80)+'」':'';
 if(kind==='package_sessions_left'&&treatment&&Number.isInteger(details.sessionsLeft)&&details.sessionsLeft>0)return '您的'+treatment+'還有 '+details.sessionsLeft+' 堂可以使用，歡迎至會員中心「療程預約」選擇方便的時段。';
 if(kind==='service_revisit'&&treatment&&Number.isInteger(details.days))return '距離您上次體驗'+treatment+'已經 '+details.days+' 天，歡迎再次預約，我們很期待再為您服務。';
 if(kind==='survey_invite'){const title=typeof details.surveyTitle==='string'&&details.surveyTitle?'「'+details.surveyTitle+'」':'問卷',gift=details.reward===true?'填寫完成可獲得一張優惠券。':'';return (treatment?(details.about==='goods'?'感謝您購買':'感謝您體驗')+treatment+'，邀請您花 1 分鐘填寫'+title+'，您的意見能幫助我們做得更好。':'邀請您填寫'+title+'，您的意見能幫助我們做得更好。')+gift;}
 // 會員自己取消 (090): the session can be booked again online.
 const money=(v)=>Number.isInteger(v)&&v>=0?'NT$ '+v.toLocaleString('en-US'):null;
 if(kind==='stored_value_added'&&money(details.amount)&&money(details.balance))return '儲值金已入帳 '+money(details.amount)+(details.bonus>0&&money(details.bonus)?'（含贈送金 '+money(details.bonus)+'）':'')+'，目前可用餘額 '+money(details.balance)+'，可用於支付療程費用。';
 if(kind==='stored_value_withdrawn'&&money(details.principal)&&money(details.bonus))return '您的儲值金已辦理退還：剩餘本金 '+money(details.principal)+' 將另行退還給您'+(details.bonus>0?'，贈送金 '+money(details.bonus)+' 不退還':'')+'，目前餘額為 NT$ 0。';
 if(kind==='points_reward'&&Number.isSafeInteger(details.points)&&details.points>0&&typeof details.reason==='string'&&details.reason)return '您獲得'+details.reason.slice(0,64)+(details.reason.endsWith('」')?'':' ')+details.points.toLocaleString('en-US')+' 點，已可使用，可至會員中心「我的點數」查看。';
 if(kind==='appointment_cancelled'&&details.byMember===true)return '您已取消療程預約。若需要重新預約，請至會員中心「我的療程」選擇時段。';
 if(!['appointment_confirmed','appointment_reminder'].includes(kind))return base;
 const value=details.startsAt;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)||!Number.isFinite(Date.parse(value)))return base;
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(value));
 const field=type=>parts.find(p=>p.type===type).value;
 return base+' 預約時間（台北）：'+field('year')+'/'+field('month')+'/'+field('day')+' '+field('hour')+':'+field('minute')+'。';
}
async function enqueue(c,{userId,kind,eventKey,notBefore=new Date(),appointmentId=null,appointmentVersion=null,details={},inApp=true}){
 if(!Object.hasOwn(TEMPLATES,kind)||typeof eventKey!=='string'||!/^[A-Za-z0-9:_-]{1,150}$/.test(eventKey))P.fail('NOTICE_EVENT_INVALID','通知事件不正確');
 const payload={...details,text:notificationText(kind,details)};
 // Deduplication is in the same transaction as the business event.
 await c.query("INSERT INTO commerce_notifications(user_id,event_key,kind,payload,not_before,appointment_id,appointment_version,provider_key,created_at) VALUES(?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE event_key=event_key",[userId,eventKey,kind,JSON.stringify(payload),P.sqlDate(notBefore),appointmentId,appointmentVersion,crypto.randomUUID()]);
 if(inApp)await recordInApp(c,{userId,kind,eventKey,appointmentId,details});
}
async function recordInApp(c,{userId,kind,eventKey,appointmentId=null,details={}}){
 const category=kind.startsWith('points_')?'points':kind==='email_changed'?'security':kind.startsWith('shipment_')||kind.startsWith('redemption_')||kind==='pickup_store_closed'?'shipment':kind.startsWith('refund_')||kind==='payment_confirmed'||kind.startsWith('stored_value_')?'payment':'order';const hash=crypto.createHash('sha256').update(P.VERSION+':'+eventKey).digest('hex');await c.query('INSERT INTO member_notifications(user_id,event_key,kind,category,reference_id,title,summary,created_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE event_key=event_key',[userId,hash,kind,category,String(details.orderId||details.familyId||appointmentId||0),notificationTitle(kind),notificationText(kind,details)]);
}
TITLES.redemption_dispatched='兌換商品已出貨';
TITLES.redemption_updated='兌換商品配送資料已更新';
TITLES.redemption_store_closed='請重新選擇取件門市';
TITLES.pickup_store_closed='請重新選擇取件門市';
// 商品評論 (schema 062): the result of the check; the notice opens the order, where the review is shown.
TEMPLATES.review_approved='您的商品評論心得已審核通過，已顯示在商品頁。';
TEMPLATES.review_rejected='您的商品評論心得未通過審核，請至訂單明細查看原因，修改後可再送出；評分已計入。';
TEMPLATES.review_hidden='您的商品評論心得已不在商品頁顯示，請至訂單明細查看原因，修改後可再送出；評分仍計入。';
TITLES.review_approved='評論心得已公開';
TITLES.review_rejected='評論心得未通過審核';
TITLES.review_hidden='評論心得已隱藏';
// 優惠券 (063): a member coupon was given (生日券 / 首購券 / 後台發放). In-app only (not in COMMERCE_LINE_KINDS).
TEMPLATES.coupon_issued='您獲得一張優惠券，可至會員中心「我的優惠券」查看，結帳時選用。';
TITLES.coupon_issued='您有一張新的優惠券';
// 優惠券到期提醒: 3 days before a member coupon ends, once (in-app only).
TEMPLATES.coupon_expiring='您有優惠券將於 3 天內到期，可至會員中心「我的優惠券」查看，結帳時選用。';
TITLES.coupon_expiring='優惠券即將到期';
// 匯款期限提醒: a bank-transfer order not yet paid, about 6 hours before its deadline (once).
TEMPLATES.payment_due_soon='您的訂單匯款期限快到了，請於期限前完成匯款並回報，逾期訂單將自動取消。';
TITLES.payment_due_soon='匯款期限即將到期';
// 到貨通知 (072): a SKU the member asked about is back in stock (in-app; LINE only if COMMERCE_LINE_KINDS lists it).
TEMPLATES.restock_available='您登記到貨通知的商品已補貨，數量有限，歡迎選購。';
TITLES.restock_available='到貨通知：商品已補貨';
// 購物車遺留提醒 (074): goods left in the cart for a day without checking out (once per cart content; in-app only).
TEMPLATES.cart_reminder='您的購物車還有商品尚未結帳，庫存與優惠以結帳時為準，歡迎回來完成訂購。';
TITLES.cart_reminder='購物車還有商品未結帳';
// 獎勵點數 (094): survey and referral rewards, usable at once (in-app; LINE only if COMMERCE_LINE_KINDS lists it).
TEMPLATES.points_reward='您獲得獎勵點數，已可使用，可至會員中心「我的點數」查看。';
TITLES.points_reward='您獲得獎勵點數';
// 評論邀請: 3 days after an order with physical goods is completed, once per order (in-app only).
TEMPLATES.review_invite='感謝您的訂購！商品使用起來還滿意嗎？歡迎到訂單明細分享使用心得，給其他會員參考。';
TITLES.review_invite='歡迎分享商品使用心得';
// 換貨申請 (074): each step of a member's exchange request (in-app; LINE only if COMMERCE_LINE_KINDS lists it).
TEMPLATES.exchange_requested='已收到換貨申請，客服確認後會通知您。';
TITLES.exchange_requested='已收到換貨申請';
TEMPLATES.exchange_approved='換貨申請已核准，請依訂單明細中的說明寄回商品。';
TITLES.exchange_approved='換貨申請已核准';
TEMPLATES.exchange_rejected='換貨申請未核准，請至訂單明細查看說明。';
TITLES.exchange_rejected='換貨申請未核准';
TEMPLATES.exchange_completed='換貨商品已寄出，請留意收件。';
TITLES.exchange_completed='換貨商品已寄出';
// 儲值金 (091): a top-up credited (online or 門市) and a 退還 (in-app; LINE only if COMMERCE_LINE_KINDS lists them).
TEMPLATES.stored_value_added='儲值金已入帳，可至會員中心「我的儲值金」查看餘額。';
TITLES.stored_value_added='儲值金已入帳';
TEMPLATES.stored_value_withdrawn='您的儲值金已辦理退還，剩餘本金將另行退還給您，贈送金不退還，目前餘額為 0。';
TITLES.stored_value_withdrawn='儲值金已退還';
module.exports={TEMPLATES,TITLES,notificationTitle,enqueue,recordInApp,notificationText};
// 會員等級 (084): upgrade / renewal / lowering, and 30 days before the tier is reviewed (in-app only; opens 會員等級).
TEMPLATES.tier_upgraded='恭喜！您的會員等級已提升，可至會員中心「會員等級」查看等級權益。';
TITLES.tier_upgraded='會員等級已提升';
TEMPLATES.tier_renewed='您的會員等級已續保 12 個月，可至會員中心「會員等級」查看。';
TITLES.tier_renewed='會員等級已續保';
TEMPLATES.tier_downgraded='您的會員等級已調整，可至會員中心「會員等級」查看目前等級與升級條件。';
TITLES.tier_downgraded='會員等級已調整';
TEMPLATES.tier_expiring='您的會員等級將於 30 天內重新評估，可至會員中心「會員等級」查看近 12 個月消費額。';
TITLES.tier_expiring='會員等級即將重新評估';
// 線上客服 (076): 客服 answered the member's chat (once until they read it; opens the chat window; in-app only).
TEMPLATES.chat_reply='客服已回覆您在線上客服的留言，點此查看。';
TITLES.chat_reply='客服已回覆您的留言';
// 收藏降價通知 (077): a product in 我的收藏 can be bought for less than when last checked (at most once in 7 days; in-app only).
TEMPLATES.price_drop='您收藏的商品降價了，數量與優惠期間有限，歡迎選購。';
TITLES.price_drop='收藏商品降價了';
// 療程後續關懷 (088): 包堂剩餘堂數提醒, 療程回訪提醒 (in-app; LINE only if COMMERCE_LINE_KINDS lists them) and the 問卷
// invitation (LINE when its survey says so, details.line).
TEMPLATES.package_sessions_left='您的包堂療程還有堂數可以使用，歡迎至會員中心「療程預約」選擇方便的時段。';
TITLES.package_sessions_left='包堂還有堂數可以預約';
TEMPLATES.service_revisit='距離您上次體驗療程已有一段時間，歡迎再次預約，我們很期待再為您服務。';
TITLES.service_revisit='歡迎再次預約療程';
TEMPLATES.survey_invite='邀請您填寫問卷，您的意見能幫助我們做得更好。';
TITLES.survey_invite='邀請您填寫問卷';
