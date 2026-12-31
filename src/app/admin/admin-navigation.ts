import { AdminIconName } from './admin-icon';
export interface AdminEntry {
  label: string;
  path: string;
  icon: AdminIconName;
  description: string;
}
export const ADMIN_GROUPS: ReadonlyArray<{ label: string; items: AdminEntry[] }> = [
  {
    label: '工作區',
    items: [
      {
        label: '工作總覽',
        path: '/admin/overview',
        icon: 'overview',
        description: '常用入口與操作指引',
      },
    ],
  },
  {
    label: '日常營運',
    items: [
      {
        label: '商品與庫存',
        path: '/admin/products',
        icon: 'products',
        description: '管理商品、規格、庫存與上下架',
      },
      {
        label: '訂單與出貨',
        path: '/admin/orders',
        icon: 'orders',
        description: '查詢訂單、核對收款與配送進度',
      },
      {
        label: '付款核對',
        path: '/admin/payments',
        icon: 'check',
        description: '確認會員匯款或退回匯款回報',
      },
      {
        label: '退款審核',
        path: '/admin/refunds',
        icon: 'orders',
        description: '登錄已完成的退款或拒絕申請',
      },
      {
        label: '換貨申請',
        path: '/admin/exchanges',
        icon: 'orders',
        description: '核准換貨、通知寄回與寄出新品',
      },
      {
        label: '銷售報表',
        path: '/admin/sales-report',
        icon: 'overview',
        description: '營業額、訂單數、付款方式與熱銷商品',
      },
      {
        label: '線上客服',
        path: '/admin/chat',
        icon: 'chat',
        description: '回覆前台客服訊息、設定客服時間',
      },
      {
        label: '療程時段與預約',
        path: '/admin/service-schedule',
        icon: 'readiness',
        description: '開放時段、確認預約與完成療程',
      },
      {
        label: '回訪提醒',
        path: '/admin/service-followups',
        icon: 'check',
        description: '包堂剩餘堂數提醒與療程回訪提醒',
      },
      {
        label: '會員管理',
        path: '/admin/members',
        icon: 'members',
        description: '會員資料、帳號狀態與服務紀錄',
      },
      {
        label: '會員等級',
        path: '/admin/member-tiers',
        icon: 'tiers',
        description: '白鑽 / 藍鑽 / 紅鑽的升級門檻與免運',
      },
      {
        label: '儲值金',
        path: '/admin/stored-value',
        icon: 'points',
        description: '儲值方案、會員餘額、門市儲值與退還',
      },
      {
        label: '點數管理',
        path: '/admin/points',
        icon: 'points',
        description: '點數回饋規則與會員點數查詢',
      },
      {
        label: '點數商城',
        path: '/admin/points-mall',
        icon: 'mall',
        description: '兌換商品、所需點數與庫存',
      },
      {
        label: '行銷活動',
        path: '/admin/promotions',
        icon: 'promotions',
        description: '打折、特價、滿額優惠與點數贈點',
      },
      {
        label: '優惠券',
        path: '/admin/coupons',
        icon: 'coupons',
        description: '優惠代碼、生日券、首購券與發放',
      },
      {
        label: '點數活動',
        path: '/admin/point-campaigns',
        icon: 'points',
        description: '手動送點、問卷等活動獎勵與推薦好友點數',
      },
      {
        label: '問卷',
        path: '/admin/surveys',
        icon: 'check',
        description: '設計問卷、發送給會員與分析結果',
      },
      {
        label: '商品評論',
        path: '/admin/reviews',
        icon: 'check',
        description: '審核會員評論、隱藏與回覆',
      },
    ],
  },
  {
    label: '網站內容',
    items: [
      {
        label: '首頁視覺',
        path: '/admin/home-banners',
        icon: 'banners',
        description: '首頁輪播、圖片與展示順序',
      },
      {
        label: '專欄文章',
        path: '/admin/articles',
        icon: 'articles',
        description: '撰寫文章與維護專欄內容',
      },
      { label: '最新消息', path: '/admin/news', icon: 'news', description: '管理公告與最新資訊' },
      {
        label: '前台展示',
        path: '/admin/storefront',
        icon: 'banners',
        description: '商品標籤、快速選購目錄、公告列與小卡片',
      },
    ],
  },
  {
    label: '設定與準備',
    items: [
      {
        label: '商品分類',
        path: '/admin/product-categories',
        icon: 'categories',
        description: '事業部、母分類與商品分類',
      },
      {
        label: '配送方式',
        path: '/admin/shipping-methods',
        icon: 'orders',
        description: '結帳可選的配送通路與運費',
      },
      {
        label: '付款方式',
        path: '/admin/payment-settings',
        icon: 'check',
        description: '結帳可選的付款方式開關',
      },
      {
        label: '通知紀錄',
        path: '/admin/notifications',
        icon: 'news',
        description: '系統寄給會員的通知與寄送結果',
      },
      {
        label: '帳號安全',
        path: '/admin/security',
        icon: 'check',
        description: '兩步驟驗證與登入紀錄',
      },
    ],
  },
];
/**
 * The sidebar groups the same pages into fewer, task-shaped sections that fold open (the 工作總覽 page keeps the finer
 * ADMIN_GROUPS above). Every page appears in exactly one section; the breadcrumb names this section too.
 */
export const SIDEBAR_SECTIONS: ReadonlyArray<{ label: string; paths: string[] }> = [
  { label: '訂單', paths: ['/admin/orders', '/admin/payments', '/admin/refunds', '/admin/exchanges', '/admin/sales-report'] },
  { label: '商品', paths: ['/admin/products', '/admin/reviews', '/admin/product-categories'] },
  { label: '療程預約', paths: ['/admin/service-schedule', '/admin/service-followups'] },
  { label: '線上客服', paths: ['/admin/chat'] },
  { label: '會員與點數', paths: ['/admin/members', '/admin/member-tiers', '/admin/stored-value', '/admin/points', '/admin/points-mall'] },
  { label: '行銷', paths: ['/admin/promotions', '/admin/coupons', '/admin/point-campaigns', '/admin/surveys'] },
  { label: '網站內容', paths: ['/admin/home-banners', '/admin/storefront', '/admin/articles', '/admin/news'] },
  { label: '設定', paths: ['/admin/shipping-methods', '/admin/payment-settings', '/admin/notifications', '/admin/security'] },
];
const ENTRY = new Map(ADMIN_GROUPS.flatMap((g) => g.items.map((i) => [i.path, i] as const)));
/** Sidebar sections with their entries (label, path, description from ADMIN_GROUPS). */
export const SIDEBAR = SIDEBAR_SECTIONS.map((s) => ({ label: s.label, items: s.paths.map((p) => ENTRY.get(p)!) }));
/** The sidebar section a page belongs to. */
export function sidebarSection(path: string) { return SIDEBAR_SECTIONS.find((s) => s.paths.includes(path))?.label; }

const PREPARATION_ROUTES = [
  '/admin/products/variants',
];
export interface AdminContext { group: string; label: string; activePath: string; preparation: boolean; parent?: { label: string; path: string }; }
export function adminContext(url: string): AdminContext {
  const path = url.split(/[?#]/)[0];
  if (PREPARATION_ROUTES.some((prefix) => path === prefix || path.startsWith(prefix + '/')))
    return {
      group: '設定與準備',
      label: '進階功能工作區',
      activePath: '/admin/readiness',
      preparation: true,
    };
  // Pages under a sidebar entry get one more crumb (e.g. 點數商城 › 兌換訂單).
  const sub = SUB_PAGES.find((p) => p.match.test(path));
  if (sub)
    for (const group of ADMIN_GROUPS)
      for (const item of group.items)
        if (item.path === sub.parent)
          return { group: sidebarSection(item.path) ?? group.label, label: sub.label, activePath: item.path, preparation: false, parent: { label: item.label, path: item.path } };
  for (const group of ADMIN_GROUPS)
    for (const item of group.items)
      if (path === item.path || path.startsWith(item.path + '/'))
        return {
          group: sidebarSection(item.path) ?? group.label,
          label: item.label,
          activePath: item.path,
          preparation: item.path === '/admin/readiness',
        };
  return { group: '工作區', label: '管理後台', activePath: '', preparation: false };
}
/** Sub-pages shown as "parent › page" in the breadcrumb. */
const SUB_PAGES: { match: RegExp; label: string; parent: string }[] = [
  { match: /^\/admin\/points-mall\/orders(\/|$)/, label: '兌換訂單', parent: '/admin/points-mall' },
  { match: /^\/admin\/products\/stock-alerts$/, label: '庫存提醒', parent: '/admin/products' },
  { match: /^\/admin\/products\/stock-movements$/, label: '庫存異動紀錄', parent: '/admin/products' },
  { match: /^\/admin\/products\/families\/add$/, label: '新增商品', parent: '/admin/products' },
  { match: /^\/admin\/products\/families\/[^/]+$/, label: '編輯商品', parent: '/admin/products' },
  { match: /^\/admin\/services\/new$/, label: '新增療程', parent: '/admin/products' },
  { match: /^\/admin\/articles\/add$/, label: '新增文章', parent: '/admin/articles' },
  { match: /^\/admin\/articles\/edit\/[^/]+$/, label: '編輯文章', parent: '/admin/articles' },
  { match: /^\/admin\/orders\/add$/, label: '新增人工訂單', parent: '/admin/orders' },
];
