import { TestBed } from '@angular/core/testing';
import { AdminNotifications } from './admin-notifications';
import { CommerceAdminApi } from './commerce-admin-api';
import { healthProblems } from './commerce-health';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('admin notifications: LINE push state and quota', () => {
  function setup(items: unknown[], health: unknown) {
    TestBed.configureTestingModule({ providers: [{ provide: CommerceAdminApi, useValue: { notifications: async () => ({ items, nextBefore: null }), health: async () => health } }] });
    return TestBed.createComponent(AdminNotifications);
  }
  const row = (kind: string, status: string, lineKind: boolean) => ({ id: kind, kind, status, not_before: '2026-12-09T01:00:00Z', user_id: '1', inAppDelivered: true, lineEnabled: true, lineKind });

  it('shows the monthly quota and marks kinds left out of LINE as 不推播', async () => {
    const f = setup([row('shipment_updated', 'suppressed', false), row('order_created', 'sent', true), row('order_created', 'suppressed', true)],
      { worker: { state: 'ok' }, line: { enabled: true, used: 12, limit: 200 } });
    f.detectChanges(); await flush(); f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('LINE 推播已啟用（本月已用 12 / 200 則）');
    const states = [...f.nativeElement.querySelectorAll('tbody tr td:last-child')].map((td: Element) => td.textContent?.trim());
    expect(states).toEqual(['不推播', '已寄出', '不需寄送']);
  });

  it('pages with 載入更多 and searches with filters; a member or order in a row narrows the list', async () => {
    const calls: Record<string, string>[] = [];
    const page = (from: number, n: number, next: string | null) => ({ items: Array.from({ length: n }, (_, i) => ({ ...row('order_created', 'sent', true), id: String(from - i), user_id: '4', order_id: '12' })), nextBefore: next });
    TestBed.configureTestingModule({ providers: [{ provide: CommerceAdminApi, useValue: {
      notifications: async (f: Record<string, string>) => { calls.push({ ...f }); return f['before'] ? page(50, 2, null) : page(100, 50, '51'); },
      health: async () => ({ worker: { state: 'ok' }, line: { enabled: true, used: 1, limit: 200 } }) } }] });
    const f = TestBed.createComponent(AdminNotifications), c = f.componentInstance;
    f.detectChanges(); await flush(); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('tbody tr').length).toBe(50);
    expect(f.nativeElement.textContent).toContain('已顯示 50 筆，還有更早的紀錄');
    (f.nativeElement.querySelector('.more button') as HTMLButtonElement).click(); await flush(); f.detectChanges();
    expect(calls[1]['before']).toBe('51');
    expect(f.nativeElement.querySelectorAll('tbody tr').length).toBe(52);
    expect(f.nativeElement.querySelector('.more')).toBeNull(); // nothing older
    c.draft = { ...c.draft, line: 'problem', from: '2026-12-01' };
    await c.search(); f.detectChanges();
    expect(calls.at(-1)).toEqual(expect.objectContaining({ line: 'problem', from: '2026-12-01' }));
    expect(calls.at(-1)!['before']).toBeUndefined(); // a new search starts from the newest
    (f.nativeElement.querySelector('tbody tr .pick button') as HTMLButtonElement).click(); await flush(); f.detectChanges();
    expect(calls.at(-1)).toEqual(expect.objectContaining({ member: '4', line: '' }));
    expect(f.nativeElement.textContent).toContain('清除條件');
  });

  it('says LINE push is off when it is off', async () => {
    const f = setup([], { worker: { state: 'ok' }, line: { enabled: false } });
    f.detectChanges(); await flush(); f.detectChanges();
    expect(f.componentInstance.lineText()).toBe('LINE 推播目前未啟用');
  });

  it('health problems: quota full, LINE unreadable, and each worker state', () => {
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, used: 200, limit: 200 } }))
      .toEqual(['LINE 本月已用 200 / 200 則，額度已用完，之後的通知只會留在站內通知。']);
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, error: true } })).toEqual(['無法讀取 LINE 訊息額度。']);
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: false }, watchdog: { state: 'stale' } })[0]).toContain('網站監控程式超過 20 分鐘沒有執行');
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: false }, watchdog: { state: 'off' } })).toEqual([]);
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, used: 159, limit: 200 } })).toEqual([]);
    for (const state of ['stale', 'halted', 'stopped', 'config_error', 'missing'] as const)
      expect(healthProblems({ worker: { state }, line: { enabled: false } })[0]).toContain('背景排程');
  });

  it('lists refused ECPay payment notices from 3 in 30 minutes, in the alert e-mail wording', () => {
    const off = { worker: { state: 'ok' as const }, line: { enabled: false } };
    expect(healthProblems({ ...off, payments: { mac: 1, apply: 1, since: '2026-12-22T01:00:00Z' } })).toEqual([]);
    expect(healthProblems({ ...off, payments: { mac: 1, apply: 2, since: '2026-12-22T01:00:00Z' } })).toEqual([
      '最近 30 分鐘有 3 則綠界付款通知沒有成功處理：2 次無法寫入訂單（綠界會再重送幾次）、1 次驗證失敗（可能是綠界金鑰設定錯誤，或有人偽造付款通知）。付款結果可能沒有更新到訂單，請到後台「付款核對」或綠界廠商後台核對。']);
  });
});
