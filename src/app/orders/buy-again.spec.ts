import { buyAgainLines } from './buy-again';

describe('buyAgainLines', () => {
  it('reads the option from either order page and adds up repeated options; lines without one are left out', () => {
    expect(buyAgainLines([
      { quantity: 1, product_name: 'PDRN 精華', sku_snapshot: { skuId: '5', familyId: '7', label: '30ml' } },
      { quantity: '2', product_name_snapshot: 'PDRN 精華', product_snapshot: JSON.stringify({ skuId: '5', familyId: '7', label: '30ml' }) },
      { quantity: 1, product_name_snapshot: '舊商品', product_snapshot: null },
      { quantity: 1, product_name_snapshot: '壞資料', product_snapshot: '{oops' },
    ])).toEqual([{ skuId: '5', familyId: '7', name: 'PDRN 精華（30ml）', quantity: 3 }]);
  });
});
