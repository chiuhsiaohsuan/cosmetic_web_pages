import { TestBed } from '@angular/core/testing';
import { RefundRequestDialog } from './refund-request';

// 申請退款 window: what it checks and the request body it hands to the order page.
describe('refund request window', () => {
  function open(detail: any, byCard = false) {
    TestBed.configureTestingModule({ imports: [RefundRequestDialog] });
    const f = TestBed.createComponent(RefundRequestDialog), c = f.componentInstance;
    f.componentRef.setInput('detail', detail); f.componentRef.setInput('byCard', byCard);
    f.detectChanges();
    const sent: Record<string, unknown>[] = [], errors: string[] = [];
    c.submitted.subscribe((b) => sent.push(b)); c.invalid.subscribe((m) => errors.push(m));
    return { f, c, sent, errors };
  }
  afterEach(() => TestBed.resetTestingModule());

  it('submits physical refunds by saved order-item ID and quantity, while service refunds retain their amount field', () => {
    const physical = { order: { order_id: '42', kind: 'physical' }, items: [{ id: '71', quantity: 3, refunded_quantity: 2 }] };
    let w = open(physical);
    w.c.refundQuantities = { '71': 2 }; w.c.refundReason = '商品瑕疵';
    w.c.submit();
    expect(w.errors.at(-1)).toContain('尚可退款數量');
    expect(w.sent).toEqual([]);
    w.c.refundQuantities = { '71': 1 }; w.c.refundShipping = 20;
    // Not paid by card: the bank account to refund to is asked for and sent with the request.
    w.c.submit();
    expect(w.errors.at(-1)).toBe('請填寫 3 位數字的銀行代碼。');
    w.c.refundAccount = { bankCode: '812', branch: '', accountNo: '0123-456789', accountName: ' 王小明 ' };
    w.c.submit();
    expect(w.sent.at(-1)).toEqual({ items: [{ orderItemId: '71', quantity: 1 }], shippingAmount: 20, reason: '商品瑕疵',
      refundAccount: { bankCode: '812', accountNo: '0123456789', accountName: '王小明' } });
    TestBed.resetTestingModule();

    // Paid by credit card: the refund goes back to the card, no account.
    w = open({ order: { order_id: '43', kind: 'service' }, items: [] }, true);
    w.c.refundReason = '商品瑕疵'; w.c.refundGoods = 50;
    w.c.submit();
    expect(w.sent.at(-1)).toEqual({ goodsAmount: 50, shippingAmount: 0, reason: '商品瑕疵' });
    // 其他 needs the customer's own words, sent after 其他：
    w.c.refundReason = '其他'; w.c.refundReasonOther = '';
    w.c.submit();
    expect(w.errors.at(-1)).toBe('請說明退款原因。');
    w.c.refundReasonOther = '搬家了無法前往';
    w.c.submit();
    expect(w.sent.at(-1)).toEqual({ goodsAmount: 50, shippingAmount: 0, reason: '其他：搬家了無法前往' });
  });

  it('opens as a modal window; 取消 and the backdrop close it', () => {
    const w = open({ order: { order_id: '43', kind: 'service' }, items: [] }, true);
    let closed = 0; w.c.closed.subscribe(() => closed++);
    const dialog = w.f.nativeElement.querySelector('dialog.refund-dialog') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(w.f.nativeElement.querySelector('.refund-account')).toBeNull();
    (w.f.nativeElement.querySelector('.refund-actions .ghost') as HTMLButtonElement).click();
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(closed).toBe(2);
  });
});
