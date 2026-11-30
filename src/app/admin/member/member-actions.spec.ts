import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AdminMemberComponent } from './member';
import { AdminMemberService } from '../../services/admin-member';
import { AuthService } from '../../services/auth';
import { SkinAnalysisService } from '../../services/skinAnalysis';

describe('member action confirmation', () => {
  function setup(status = 'active') {
    const user = { id: 7, name: 'Test member', status };
    const result = new Subject<any>();
    const api = { getUsers: vi.fn().mockReturnValue(of([user])), updateStatus: vi.fn().mockReturnValue(result), deleteUser: vi.fn().mockReturnValue(result) };
    TestBed.configureTestingModule({ providers: [provideRouter([]),
      { provide: AdminMemberService, useValue: api },
      { provide: AuthService, useValue: { getUser: () => ({ id: 99 }) } },
      { provide: SkinAnalysisService, useValue: {} },
    ] });
    const f = TestBed.createComponent(AdminMemberComponent);
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('dialog');
    const close = vi.fn();
    Object.defineProperty(dialog, 'showModal', { value: vi.fn() });
    Object.defineProperty(dialog, 'close', { value: close });
    return { f, c: f.componentInstance, user, result, api, close };
  }
  afterEach(() => TestBed.resetTestingModule());
  it.each(['suspend', 'enable', 'delete'])('blocks repeating an uncertain %s until a successful fresh read', kind => {
    const { c, user, api, result } = setup(kind === 'enable' ? 'disabled' : 'active');
    if (kind === 'delete') c.deleteUser(user); else c.changeStatus(user);
    c.confirmAction();
    result.error(kind === 'delete' ? { status: 503, error: { code: 'COMMIT_UNKNOWN' } } : { status: 0 });
    expect(c.needsReview()).toBe(true);
    expect(c.users()[0].status).toBe(user.status);
    c.confirmAction();
    c.loadUsers();
    expect(api.getUsers).toHaveBeenCalledOnce();
    c.cancelAction();
    c.changeStatus(user); c.deleteUser(user);
    expect(c.actionPending()).toBeNull();
    api.getUsers.mockReturnValueOnce(throwError(() => ({ status: 403 })));
    c.loadUsers();
    expect(c.needsReview()).toBe(true);
    expect(c.error()).toContain('登入');
    c.loadUsers();
    expect(c.needsReview()).toBe(false);
    c.changeStatus(user);
    expect(c.actionPending()).not.toBeNull();
    expect(api.updateStatus.mock.calls.length + api.deleteUser.mock.calls.length).toBe(1);
  });
  it('cancels suspension and deletion without a request', () => {
    const { c, user, api } = setup();
    c.changeStatus(user);
    c.cancelAction();
    c.deleteUser(user);
    c.cancelAction();
    c.confirmAction();
    expect(api.updateStatus).not.toHaveBeenCalled();
    expect(api.deleteUser).not.toHaveBeenCalled();
  });
  it('locks the chosen action and changes status only after success', () => {
    const { c, user, api, result, close } = setup();
    c.changeStatus(user);
    c.deleteUser(user);
    c.confirmAction();
    c.confirmAction();
    c.cancelAction(new Event('cancel', { cancelable: true }));
    expect(close).not.toHaveBeenCalled();
    expect(api.updateStatus).toHaveBeenCalledExactlyOnceWith(7, 'disabled');
    expect(api.deleteUser).not.toHaveBeenCalled();
    expect(c.users()[0].status).toBe('active');
    result.next({});
    expect(c.users()[0].status).toBe('disabled');
    expect(c.actionPending()).toBeNull();
    expect(c.message()).toBeTruthy();
  });
  it('preserves the member and shows an error when deletion fails', () => {
    const { f, c, user, result } = setup();
    c.deleteUser(user);
    c.confirmAction();
    result.error({ status: 500 });
    f.detectChanges();
    expect(c.users()).toHaveLength(1);
    expect(c.actionPending()?.kind).toBe('delete');
    expect(c.saving()).toBe(false);
    expect(f.nativeElement.querySelector('dialog [role=alert]')).toBeTruthy();
  });
  it('removes the member only after a confirmed successful deletion', () => {
    const { c, user, result } = setup();
    c.deleteUser(user);
    c.confirmAction();
    expect(c.users()).toHaveLength(1);
    result.next({});
    expect(c.users()).toHaveLength(0);
    expect(c.actionPending()).toBeNull();
  });
});
