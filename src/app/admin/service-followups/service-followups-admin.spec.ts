import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ServiceFollowupsAdmin } from './service-followups-admin';

const settings = (v: string, idle = 60) => ({ settings: { packageIdleDays: idle, version: v }, sent: { packages: 3, revisits: 1 },
  treatments: [{ productId: '3', name: '水光', active: true, revisitDays: 30 }] });

describe('ServiceFollowupsAdmin (088 回訪提醒)', () => {
  it('saves 包堂提醒 with the version and one treatment\'s 回訪天數 (blank = 不提醒)', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(ServiceFollowupsAdmin);
    const http = TestBed.inject(HttpTestingController), el = f.nativeElement as HTMLElement;
    http.expectOne((r) => r.url.endsWith('/service-followups/settings')).flush(settings('4'));
    f.detectChanges();
    expect(Array.from(el.querySelectorAll('.tile strong')).map((t) => t.textContent!.trim())).toEqual(['3 則', '1 則']);
    expect(el.querySelectorAll('.revisit-table tbody tr').length).toBe(1);
    expect(el.querySelector('.lead a')!.getAttribute('href')).toBe('/admin/surveys');
    const c = f.componentInstance;
    c.form.packageIdleDays = '45';
    c.save();
    const put = http.expectOne((r) => r.url.endsWith('/service-followups/settings') && r.method === 'PUT');
    expect(put.request.body).toEqual({ packageIdleDays: 45, expectedVersion: '4' });
    put.flush(settings('5', 45));
    const row = c.revisits()[0];
    expect(c.changed(row)).toBe(false);
    row.draft = '';
    expect(c.changed(row)).toBe(true);
    c.saveRevisit(row);
    const r = http.expectOne((x) => x.url.endsWith('/service-followups/revisit/3'));
    expect(r.request.body).toEqual({ revisitDays: null });
    r.flush({ productId: '3', revisitDays: null });
    expect(c.message()).toContain('不寄回訪提醒');
  });
});
