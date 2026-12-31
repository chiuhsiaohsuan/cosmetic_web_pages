import { salesCsv, salesCsvName } from './sales-report-csv';
import type { SalesReportData } from './sales-report';

const data: SalesReportData = {
  from: '2026-12-01', to: '2026-12-31', unit: 'day',
  totals: { revenue: 12600, orders: 4, average: 3150, refunds: 1600, refundCount: 1, net: 11000 },
  series: [{ period: '2026-12-01', revenue: 1600, orders: 1 }, { period: '2026-12-02', revenue: 11000, orders: 3 }],
  methods: [{ method: '信用卡', revenue: 9400, orders: 2 }, { method: '儲值金＋信用卡', revenue: 3200, orders: 2 }],
  top: [{ familyId: '21', name: 'PDRN 肌光外泌體精華, 30mL', quantity: 2, revenue: 5600 }],
  customers: {
    members: 3, guestOrders: 1, guestRevenue: 800, newCustomers: { members: 2, orders: 2, revenue: 4000 }, returning: { members: 1, orders: 1, revenue: 7800 },
    repeatRate: 33.3, bands: [{ label: 'NT$ 1,000 以下', orders: 1, revenue: 800 }], coupons: { orders: 1, revenue: 3000, discount: 300 },
    byTier: [{ key: 'blue', label: '藍鑽', members: 1, orders: 2, revenue: 7800, average: 3900 }], bySource: null,
  },
  treatments: {
    singles: 2, packages: 1, revenue: 9600, sessionsDone: 3, outstanding: { orders: 1, paidSessions: 4, bonusSessions: 1, value: 6400 }, trial: null,
    byTreatment: [{ id: '3', name: '深層保濕護理 60 分鐘', singles: 2, packages: 1, revenue: 9600, sessionsDone: 3, openSessions: 5, openValue: 6400 }],
  },
  storedValue: { topups: { count: 2, principal: 11000, bonus: 1600, online: 0, shop: 11000 }, used: { count: 1, principal: 1600, bonus: 0 },
    withdrawn: { count: 0, principal: 0, bonus: 0 }, held: { members: 1, principal: 9400, bonus: 1600 } },
};

describe('salesCsv', () => {
  const csv = salesCsv(data);
  const lines = csv.slice(1).split('\r\n');

  it('is UTF-8 with BOM and CRLF, named after the period', () => {
    expect(csv.startsWith('\uFEFF銷售報表,2026/12/01 – 2026/12/31\r\n')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(salesCsvName(data)).toBe('銷售報表_20261201-20261231.csv');
  });

  it('has every block with plain numbers Excel can sum', () => {
    for (const title of ['重點數字', '每日營業額', '付款方式', '熱銷商品', '會員分析', '客單價分布', '會員等級', '療程分析', '儲值金']) expect(lines).toContain(title);
    expect(lines).not.toContain('得知管道'); // null before 086: left out
    expect(lines).toContain('營業額,12600');
    expect(lines).toContain('扣除退款後,11000');
    expect(lines).toContain('2026/12/02,11000,3');
    expect(lines).toContain('儲值金＋信用卡,3200,2');
    expect(lines).toContain('1,"PDRN 肌光外泌體精華, 30mL",2,5600'); // a comma in a name is quoted
    expect(lines).toContain('藍鑽,1,2,7800,3900');
    expect(lines).toContain('深層保濕護理 60 分鐘,2,1,9600,3,5,6400');
    expect(lines).toContain('期間儲值,2,11000,1600');
    expect(lines).toContain('目前餘額（有餘額的會員數）,1,9400,1600');
  });

  it('leaves out the blocks an older server does not send', () => {
    const old = salesCsv({ ...data, customers: undefined, treatments: null, storedValue: undefined }).split('\r\n');
    expect(old).not.toContain('會員分析');
    expect(old).not.toContain('療程分析');
    expect(old).not.toContain('儲值金');
    expect(old).toContain('熱銷商品');
  });
});
