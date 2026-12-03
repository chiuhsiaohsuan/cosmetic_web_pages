// Synthetic proposals only. No mapping of real products, names or ID ranges.
export const DEMO_BUSINESS_GROUPS = [
 {id:11,name:'食品禮贈',slug:'demo-food-gifts',division_slug:'food',sort_order:1,is_active:true,show_in_nav:true},
 {id:12,name:'食品與營養',slug:'demo-food-nutrition',division_slug:'food',sort_order:2,is_active:true,show_in_nav:true},
 {id:21,name:'季節農產',slug:'demo-seasonal-produce',division_slug:'agriculture',sort_order:1,is_active:true,show_in_nav:true},
];
export const DEMO_BUSINESS_CATEGORIES = [
 {id:21,name:'糕點伴手禮',slug:'demo-pastry',group_id:11,division_slug:'food',sort_order:1,is_active:true,show_in_nav:true},
 {id:22,name:'一般食品',slug:'demo-food',group_id:12,division_slug:'food',sort_order:1,is_active:true,show_in_nav:true},
 {id:23,name:'保健食品資訊',slug:'demo-nutrition',group_id:12,division_slug:'food',sort_order:2,is_active:true,show_in_nav:true},
 {id:31,name:'季節蔬菜',slug:'demo-vegetables',group_id:21,division_slug:'agriculture',sort_order:1,is_active:true,show_in_nav:true},
 {id:32,name:'當季水果',slug:'demo-fruit',group_id:21,division_slug:'agriculture',sort_order:2,is_active:true,show_in_nav:true},
];
export const DEMO_LEGACY_DIVISIONS:Record<string,string>={701:'beauty',702:'beauty',901:'beauty',902:'beauty',1701:'beauty',1702:'beauty',703:'beauty',704:'beauty',705:'beauty'};
const layout=(attributes:{label:string;value:string}[])=>({version:1,template:'general',showSkinTypes:false,attributes,sections:[{title:'商品資訊（合成展示）',body:'以下資訊與數值僅供主管體驗，尚未確認實際販售內容。'}]});
export const DEMO_BUSINESS_PRODUCTS = [
 {id:1101,name:'季節糕點禮盒（合成示例）',division_slug:'food',category_id:21,price:800,member_price:760,stock:12,image:'demo-food.svg',demo_sale_reason:'過敏原、保存期限與配送政策待確認',content_layout:layout([{label:'內容 / 重量',value:'示例 6 入，重量待確認'},{label:'過敏原',value:'待供應商提供，不作實際食用依據'},{label:'保存期限 / 條件',value:'待確認，未開放配送'}])},
 {id:1102,name:'日常食品組（合成示例）',division_slug:'food',category_id:22,price:500,member_price:450,stock:6,image:'demo-food.svg',demo_sale_reason:'實際成分、規格與配送方式待確認',content_layout:layout([{label:'成分',value:'待確認'},{label:'保存條件',value:'待確認'}])},
 {id:1103,name:'營養食品資訊（合成示例）',division_slug:'food',category_id:23,price:1200,member_price:1100,stock:0,image:'demo-food.svg',demo_sale_reason:'食品分類、標示及宣稱待審核',content_layout:layout([{label:'一般 / 保健食品分類',value:'待公司與供應商確認；不展示療效宣稱'}])},
 {id:1201,name:'季節蔬菜箱（合成示例）',division_slug:'agriculture',category_id:31,price:600,member_price:570,stock:5,image:'demo-agriculture.svg',demo_sale_reason:'配送溫層、採收及出貨安排待確認',content_layout:layout([{label:'產地 / 品種',value:'合成資料，實際產地待確認'},{label:'重量 / 單位',value:'示例一箱，不支援實際秤重計價'},{label:'採收與配送',value:'待確認；冷藏配送尚未實作'}])},
 {id:1202,name:'當季水果禮盒（合成示例）',division_slug:'agriculture',category_id:32,price:900,member_price:850,stock:3,image:'demo-agriculture.svg',demo_sale_reason:'產季、實際可售量及特殊運費待確認',content_layout:layout([{label:'產季',value:'示例月份，非實際供貨承諾'},{label:'保存方式',value:'待確認'}])},
 {id:930,name:'美容護理體驗（合成示例）',division_slug:'beauty',category_id:3,price:1500,member_price:1400,stock:0,image:'demo-701.svg',demo_sale_reason:'預約、服務履約與取消政策待確認',content_layout:layout([{label:'服務時間',value:'示例 60 分鐘'},{label:'預約方式',value:'尚未開放預約，請勿視為可購票券'}])},
].map(p=>({...p,product_code:'CY-DEMO-'+p.id,catalog_visibility:'public',fulfillment_type:'physical',demo_sale_blocked:true,status:'active',isHot:0,description:'主管功能展示 / 合成商品 / 非真實販售'}));
