import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AdminNews } from './news/admin-news';
import { NewsService } from '../services/news';
import { AdminMemberComponent } from './member/member';
import { AdminMemberService } from '../services/admin-member';
import { SkinAnalysisService } from '../services/skinAnalysis';
import { AuthService } from '../services/auth';
import { adminReadError } from './admin-state';

describe('Admin workspace read and form states', () => {
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  beforeAll(() => Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable:true, value:function(this:HTMLDialogElement){this.setAttribute('open','');},
  }));
  afterAll(() => {
    if(showModal) Object.defineProperty(HTMLDialogElement.prototype,'showModal',showModal);
    else delete (HTMLDialogElement.prototype as any).showModal;
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  function news(service: any) {
    TestBed.configureTestingModule({
      imports: [AdminNews],
      providers: [{ provide: NewsService, useValue: service }],
    });
    const fixture = TestBed.createComponent(AdminNews);
    fixture.detectChanges();
    return fixture;
  }

  it('does not present a failed news read as an empty list or show stale rows', () => {
    const service = {
      getNews: vi.fn().mockReturnValue(of([{ id: 1, title: '合成新聞', date: '2026-10-25' }])),
    };
    const f = news(service);
    expect(f.nativeElement.querySelector('tbody')).not.toBeNull();
    service.getNews.mockReturnValue(throwError(() => ({ status: 403 })));
    f.componentInstance.loadNews();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('權限不足');
    expect(f.nativeElement.querySelector('tbody')).toBeNull();
    expect(f.nativeElement.textContent).not.toContain('目前沒有新聞');
  });

  it('keeps the new-news form closed until requested and rejects whitespace titles', () => {
    const service = { getNews: () => of([]), createNews: vi.fn() };
    const f = news(service);
    expect(f.nativeElement.querySelector('form')).toBeNull();
    f.componentInstance.startCreate();
    f.componentInstance.newsDate.set('2026-10-25');
    f.componentInstance.newsTitle.set('  ');
    f.componentInstance.saveNews();
    f.detectChanges();
    expect(service.createNews).not.toHaveBeenCalled();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('非空白');
  });

  it('prevents duplicate news submission while pending and retains errors on the form', () => {
    const result = new Subject();
    const service = { getNews: () => of([]), createNews: vi.fn(() => result) };
    const f = news(service),
      c = f.componentInstance;
    c.startCreate();
    c.newsDate.set('2026-10-25');
    c.newsTitle.set('合成新聞');
    c.saveNews();
    c.saveNews();
    expect(service.createNews).toHaveBeenCalledTimes(1);
    result.error({ status: 500 });
    f.detectChanges();
    expect(c.editorOpen()).toBe(true);
    expect(c.saving()).toBe(false);
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('新增失敗');
  });

  it('distinguishes a pending member read from a disabled service', () => {
    const data = new Subject<any[]>();
    TestBed.configureTestingModule({
      imports: [AdminMemberComponent],
      providers: [
        provideRouter([]),
        { provide: AdminMemberService, useValue: { getUsers: () => data } },
        { provide: AuthService, useValue: {} },
        { provide: SkinAnalysisService, useValue: {} },
      ],
    });
    const f = TestBed.createComponent(AdminMemberComponent);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('正在讀取會員');
    data.error({ status: 503 });
    f.detectChanges();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('尚未開放');
    expect(f.nativeElement.textContent).not.toContain('目前沒有會員資料');
  });

  it('does not send a suspension or deletion after the operator cancels confirmation', () => {
    const service = { getUsers: () => of([]), updateStatus: vi.fn(), deleteUser: vi.fn() };
    TestBed.configureTestingModule({
      imports: [AdminMemberComponent],
      providers: [
        provideRouter([]),
        { provide: AdminMemberService, useValue: service },
        { provide: AuthService, useValue: {} },
        { provide: SkinAnalysisService, useValue: {} },
      ],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const f = TestBed.createComponent(AdminMemberComponent);
    const user = { id: 1000, name: '合成會員', status: 'active' };
    f.componentInstance.changeStatus(user);
    f.componentInstance.deleteUser(user);
    expect(service.updateStatus).not.toHaveBeenCalled();
    expect(service.deleteUser).not.toHaveBeenCalled();
  });

  it('keeps permission, unavailable-service and transport failures distinct without exposing server details', () => {
    expect(adminReadError({ status: 401 }, '商品')).toContain('登入');
    expect(adminReadError({ status: 503 }, '商品')).toContain('尚未開放');
    expect(adminReadError({ status: 500 }, '商品')).toContain('不代表資料不存在');
  });
});
