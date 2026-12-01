import { shipmentTimeLabel } from './shipment-time';

describe('shipment time provenance and Taipei display', () => {
  it('preserves the old order4 wall clock without asserting UTC', () => {
    expect(shipmentTimeLabel('2026-11-11 00:46:55.769', '')).toBe('2026-11-11 00:46:55.769（時區未驗證）');
    expect(shipmentTimeLabel('2026-11-11T00:46:55', '')).toBe('2026-11-11 00:46:55（時區未驗證）');
  });
  it('renders UTC and offset representations of the same instant identically', () => {
    const result = '2026/11/11 00:46:55（台北）';
    expect(shipmentTimeLabel('2026-11-10T16:46:55.769Z', '')).toBe(result);
    expect(shipmentTimeLabel('2026-11-11T00:46:55.769+08:00', '')).toBe(result);
    expect(shipmentTimeLabel('2026-11-10T11:46:55.769-05:00', '')).toBe(result);
  });
  it('handles the Taipei date boundary and midnight explicitly', () => {
    expect(shipmentTimeLabel('2026-12-31T16:00:00Z', '')).toBe('2027/01/01 00:00:00（台北）');
  });
  it('does not invent dates for missing or invalid instants', () => {
    expect(shipmentTimeLabel(null, '尚未交寄')).toBe('尚未交寄');
    expect(shipmentTimeLabel('2026-99-99T00:00:00Z', '')).toBe('時間格式異常（未轉換）');
  });
});
