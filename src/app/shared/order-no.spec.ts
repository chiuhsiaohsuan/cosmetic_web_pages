import { orderRef, orderRefs, OrderNoPipe } from './order-no';

describe('訂單編號 display', () => {
  it('shows the number next to the id, or #id without one', () => {
    expect(orderRef({ order_id: '4', order_no: '261217K7Q4M2' })).toBe('261217K7Q4M2');
    expect(orderRef({ orderId: '5', orderNo: '261217ABCDEF' })).toBe('261217ABCDEF');
    expect(orderRef({ id: 6, order_status: '已成立', order_no: '261217HJKMNP' })).toBe('261217HJKMNP');
    expect(orderRef({ order_id: '4' })).toBe('#4');
    expect(orderRef({ id: 7 })).toBe('#7');
    expect(orderRef(null)).toBe('');
    expect(orderRef('8')).toBe('#8');
  });
  it('named id fields: linked / used / hold', () => {
    expect(orderRef({ id: 1, linked_order_id: '9', linked_order_no: '261216QRSTUV' }, 'linked_order_id')).toBe('261216QRSTUV');
    expect(orderRef({ usedOrderId: '10', usedOrderNo: '261215WXYZ23' }, 'usedOrderId')).toBe('261215WXYZ23');
    expect(orderRef({ holdOrderId: '11' }, 'holdOrderId')).toBe('#11');
    expect(new OrderNoPipe().transform({ linkedOrderId: '12', linkedOrderNo: '261214AAAAAA' }, 'linkedOrderId')).toBe('261214AAAAAA');
  });
  it('lists: orderIds with orderNos, one left out', () => {
    const g = { orderIds: ['1', '2', '3'], orderNos: ['261217AAAAAA', null, '261217CCCCCC'] };
    expect(orderRefs(g)).toEqual(['261217AAAAAA', '#2', '261217CCCCCC']);
    expect(orderRefs(g, 'orderIds', 3)).toEqual(['261217AAAAAA', '#2']);
    expect(orderRefs({ orderIds: ['4'] })).toEqual(['#4']);
  });
});
