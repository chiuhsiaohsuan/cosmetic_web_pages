// Demo taxonomy only. Names do not define fulfillment or booking policies.
export const DEMO_CATEGORY_GROUPS = [
  { id: 1, name: '商品', slug: 'products', sort_order: 1, is_active: true, show_in_nav: true },
  { id: 2, name: '禮盒', slug: 'gifts', sort_order: 2, is_active: true, show_in_nav: true },
  { id: 3, name: '療程', slug: 'treatments', sort_order: 3, is_active: true, show_in_nav: true },
];
export const DEMO_CATEGORIES = [
  {
    id: 1,
    name: '保養系列',
    slug: 'care',
    group_id: 1,
    sort_order: 1,
    is_active: true,
    show_in_nav: true,
  },
  {
    id: 2,
    name: '禮贈系列',
    slug: 'gift-sets',
    group_id: 2,
    sort_order: 2,
    is_active: true,
    show_in_nav: true,
  },
  {
    id: 3,
    name: '體驗療程',
    slug: 'experiences',
    group_id: 3,
    sort_order: 3,
    is_active: true,
    show_in_nav: true,
  },
];
export const DEMO_REWARD_PRODUCTS = [
  {id:703,name:'商城專用合成試用包',category_id:1,stock:10,fulfillment_type:'physical',pointsCost:10},
  {id:704,name:'商城專用合成折價券',category_id:2,stock:20,fulfillment_type:'manual_review',pointsCost:20},
  {id:705,name:'商城專用合成療程體驗',category_id:3,stock:5,fulfillment_type:'manual_review',pointsCost:60},
];
export const DEMO_VARIANT_PRODUCTS = [
  {id:901,product_code:'CY-DEMO-30',variant_group:'CY-DEMO-SERUM',variant_label:'30ml',name:'柔潤精華（合成展示）',price:1200,member_price:1080,stock:8,image:'demo-serum-30.svg'},
  {id:902,product_code:'CY-DEMO-200',variant_group:'CY-DEMO-SERUM',variant_label:'200ml',name:'柔潤精華（合成展示）',price:4800,member_price:4320,stock:3,image:'demo-serum-200.svg'},
];
