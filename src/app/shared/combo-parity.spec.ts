// 搭配優惠 / 分區搭配: the storefront estimate and card wording must agree with checkout and the share pages.
// The cases live in src/testing/combo-parity.json; backend/test/combo-parity.test.js runs them on the server side.
import cases from '../../testing/combo-parity.json';
import { ComboOffer, comboHeadline, comboRange, mixEstimate, zoneSets } from './promotion-combos';

const base = { id: '1', name: 'x', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z' };

describe('優惠組合 parity with checkout (shared cases)', () => {
  it('分區湊組 picks the same sets and items', () => {
    for (const c of cases.zoneSets) expect([c.name, zoneSets(c.masks, c.quantities)]).toEqual([c.name, { sets: c.sets, chosen: c.chosen }]);
  });
  it('the 選購頁 estimate saves what checkout discounts', () => {
    for (const c of cases.mix) {
      const combo = { ...base, kind: 'mix_match', ...c.combo, zones: (c.combo as any).zones?.map((z: any) => ({ ...z, targets: [] })) } as ComboOffer;
      const e = mixEstimate(combo, c.units.map((u) => u[0] as number), c.units.map((u) => u[1] as string));
      expect([c.name, e.sets, e.saving]).toEqual([c.name, c.sets, c.saving]);
    }
  });
  it('cards word a combo like the share pages', () => {
    for (const c of cases.headlines) {
      const combo = { ...base, ...c.combo } as ComboOffer;
      expect(comboHeadline(combo)).toBe(c.headline);
      if (c.range !== null) expect(comboRange(combo)).toBe(c.range);
    }
  });
});
