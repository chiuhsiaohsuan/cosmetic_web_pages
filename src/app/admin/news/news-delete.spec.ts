import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { AdminNews } from './admin-news';
import { NewsService } from '../../services/news';

describe('news deletion confirmation', () => {
  function setup() {
    const article = { id: 7, title: 'Test article', description: 'Description', context: 'Content', category: 'trend', date: '2026-11-13', image: '' };
    const pending = new Subject<object>();
    const api = { getNews: () => of([article]), deleteNews: vi.fn().mockReturnValue(pending) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: NewsService, useValue: api }] });
    const f = TestBed.createComponent(AdminNews);
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const show = vi.fn(), close = vi.fn();
    Object.defineProperty(dialog, 'showModal', { value: show });
    Object.defineProperty(dialog, 'close', { value: close });
    return { f, c: f.componentInstance, pending, api, show, close };
  }
  afterEach(() => TestBed.resetTestingModule());
  it('keeps editing and deletion mutually exclusive', () => {
    const { c, api, show } = setup();
    c.saving.set(true);
    c.deleteNews(7);
    expect(show).not.toHaveBeenCalled();
    c.saving.set(false);
    c.editorOpen.set(true);
    c.deleteNews(7);
    expect(show).not.toHaveBeenCalled();
    c.editorOpen.set(false);
    c.deleteNews(7);
    c.startCreate();
    c.editNews({ id: 7, title: 'Other', date: '2026-11-13' });
    c.saveNews();
    expect(c.editorOpen()).toBe(false);
    expect(c.pendingDelete()?.id).toBe(7);
    expect(api.deleteNews).not.toHaveBeenCalled();
  });
  it('requires confirmation and permits cancellation without a write', () => {
    const { f, c, api, show, close } = setup();
    c.deleteNews(7);
    f.detectChanges();
    expect(show).toHaveBeenCalledOnce();
    expect(f.nativeElement.querySelector('dialog').textContent).toContain('Test article');
    expect(api.deleteNews).not.toHaveBeenCalled();
    c.cancelDelete();
    c.confirmDelete();
    expect(close).toHaveBeenCalledOnce();
    expect(api.deleteNews).not.toHaveBeenCalled();
    expect(c.newsList()).toHaveLength(1);
  });
  it('submits once, blocks cancellation while pending and updates only after success', () => {
    const { f, c, api, pending, close } = setup();
    c.deleteNews(7);
    c.confirmDelete();
    c.confirmDelete();
    const escape = new Event('cancel', { cancelable: true });
    c.cancelDelete(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(api.deleteNews).toHaveBeenCalledExactlyOnceWith(7);
    expect(c.newsList()).toHaveLength(1);
    pending.next({});
    f.detectChanges();
    expect(c.newsList()).toHaveLength(0);
    expect(c.pendingDelete()).toBeNull();
    expect(f.nativeElement.querySelector('[role=status]').textContent).toContain('消息已刪除');
    expect(document.activeElement).toBe(f.nativeElement.querySelector('h2[tabindex]'));
  });
  it('retains data and confirmation when deletion fails, without automatic retry', () => {
    const { f, c, api, pending, close } = setup();
    c.deleteNews(7);
    c.confirmDelete();
    pending.error({ error: { message: 'Failed request' } });
    f.detectChanges();
    expect(c.newsList()).toHaveLength(1);
    expect(c.pendingDelete()?.id).toBe(7);
    expect(c.deleting()).toBe(false);
    expect(f.nativeElement.querySelector('dialog [role=alert]').textContent).toContain('Failed request');
    expect(close).not.toHaveBeenCalled();
    expect(api.deleteNews).toHaveBeenCalledOnce();
  });
});
