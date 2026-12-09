import { TestBed } from '@angular/core/testing';
import { AdminNotifications } from './admin-notifications';
import { CommerceAdminApi } from './commerce-admin-api';
import { healthProblems } from './commerce-health';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('admin notifications: LINE push state and quota', () => {
  function setup(items: unknown[], health: unknown) {
    TestBed.configureTestingModule({ providers: [{ provide: CommerceAdminApi, useValue: { notifications: async () => items, health: async () => health } }] });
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

  it('says LINE push is off when it is off', async () => {
    const f = setup([], { worker: { state: 'ok' }, line: { enabled: false } });
    f.detectChanges(); await flush(); f.detectChanges();
    expect(f.componentInstance.lineText()).toBe('LINE 推播目前未啟用');
  });

  it('health problems: quota full, LINE unreadable, and each worker state', () => {
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, used: 200, limit: 200 } }))
      .toEqual(['LINE 本月已用 200 / 200 則，額度已用完，之後的通知只會留在站內通知。']);
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, error: true } })).toEqual(['無法讀取 LINE 訊息額度。']);
    expect(healthProblems({ worker: { state: 'ok' }, line: { enabled: true, used: 159, limit: 200 } })).toEqual([]);
    for (const state of ['stale', 'halted', 'stopped', 'config_error', 'missing'] as const)
      expect(healthProblems({ worker: { state }, line: { enabled: false } })[0]).toContain('背景排程');
  });
});
