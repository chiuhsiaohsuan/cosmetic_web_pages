import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { AdminMemberComponent } from './member';
import { AdminMemberService } from '../../services/admin-member';
import { AuthService } from '../../services/auth';
import { SkinAnalysisService } from '../../services/skinAnalysis';

describe('member analysis detail lifecycle', () => {
  function setup() {
    const first = new Subject<any[]>(), second = new Subject<any[]>();
    const get = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
    TestBed.configureTestingModule({ providers: [provideRouter([]),
      { provide: AdminMemberService, useValue: { getUsers: () => of([]) } },
      { provide: AuthService, useValue: {} },
      { provide: SkinAnalysisService, useValue: { getUserAnalysis: get } },
    ] });
    const f = TestBed.createComponent(AdminMemberComponent);
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('.member-detail-dialog');
    Object.defineProperty(dialog, 'showModal', { value: vi.fn(() => dialog.setAttribute('open', '')) });
    Object.defineProperty(dialog, 'close', { value: vi.fn(() => dialog.removeAttribute('open')) });
    return { f, c: f.componentInstance, first, second, get };
  }
  afterEach(() => TestBed.resetTestingModule());
  it('cancels the previous read when switching members and never displays stale data', () => {
    const { c, first, second, get } = setup();
    c.showDetail({ id: 1, name: 'First' });
    c.showDetail({ id: 2, name: 'Second' });
    expect(first.observed).toBe(false);
    first.next([{ id: 10 }]);
    expect(c.skinAnalysisRecords()).toEqual([]);
    second.next([{ id: 20 }]);
    expect(c.skinAnalysisRecords()[0].id).toBe(20);
    expect(c.selectedUser().id).toBe(2);
    expect(get).toHaveBeenLastCalledWith(2);
  });
  it('offers a retry for read errors and distinguishes a successful empty result', () => {
    const { f, c, first, second, get } = setup();
    c.showDetail({ id: 1, name: 'First' });
    first.error({ status: 503 });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.member-detail-dialog [role=alert]')).toBeTruthy();
    expect(f.nativeElement.querySelector('.member-detail-dialog').textContent).not.toContain('尚未進行肌膚檢測');
    f.nativeElement.querySelector('.member-detail-dialog app-admin-state button').click();
    expect(get).toHaveBeenCalledTimes(2);
    second.next([]);
    f.detectChanges();
    expect(c.skinAnalysisError()).toBe('');
    expect(f.nativeElement.querySelector('.member-detail-dialog').textContent).toContain('尚未進行肌膚檢測');
  });
  it('cancels reads and clears detail data on close and destroy', () => {
    const { f, c, first, second } = setup();
    c.showDetail({ id: 1 });
    const escape = new Event('cancel', { cancelable: true });
    c.closeDetail(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(first.observed).toBe(false);
    expect(c.selectedUser()).toBeNull();
    expect(c.skinAnalysisLoading()).toBe(false);
    c.showDetail({ id: 2 });
    f.destroy();
    expect(second.observed).toBe(false);
  });
});
