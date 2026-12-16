import { describe, expect, it } from 'vitest';
import { codCsv, taipeiDate } from './admin-cod-report';

describe('代收對帳 CSV', () => {
  it('lists each collected order in Taipei time and ends with the total', () => {
    const csv = codCsv({ from: '2026-12-01', to: '2026-12-31', count: 2, total: 1900, items: [
      { orderId: '78', receiverName: '王小明', amount: 1340, collectedAt: '2026-12-22T02:30:00.000Z', subtype: 'UNIMARTC2C', logisticsId: '3907583', storeName: '測試門市', trackingNumber: 'D88718515521', carrier: '7-ELEVEN 交貨便' },
      { orderId: '80', receiverName: '=李小華', amount: 560, collectedAt: '2026-12-23T17:00:00.000Z', subtype: 'FAMIC2C', logisticsId: '', storeName: '全家, 店', trackingNumber: '', carrier: '全家店到店' },
    ] });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('取件時間,訂單編號,收件人,物流,門市,託運單號,綠界物流編號,代收金額');
    expect(lines[1]).toBe('2026/12/22 10:30,78,王小明,7-ELEVEN 交貨便,測試門市,D88718515521,3907583,1340');
    expect(lines[2]).toBe(`2026/12/24 01:00,80,'=李小華,全家店到店,"全家, 店",,,560`);
    expect(lines[3]).toBe('合計,2 筆,,,,,,1900');
  });
  it('dates are Taipei days', () => {
    expect(taipeiDate(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01-01');
  });
});
