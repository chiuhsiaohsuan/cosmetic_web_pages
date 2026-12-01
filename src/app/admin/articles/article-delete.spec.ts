import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AdminArticlesComponent } from './articles';
import { ArticleService } from '../../services/admin-article';

describe('article deletion confirmation', () => {
  function setup() {
    const article = { id: 7, title: 'Test article', description: 'Description', context: 'Content', category: 'trend', date: '2026-11-13', image: '' };
    const pending = new Subject<object>();
    const api = { getArticles: () => of([article]), deleteArticle: vi.fn().mockReturnValue(pending) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ArticleService, useValue: api }] });
    const f = TestBed.createComponent(AdminArticlesComponent);
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const show = vi.fn(), close = vi.fn();
    Object.defineProperty(dialog, 'showModal', { value: show });
    Object.defineProperty(dialog, 'close', { value: close });
    return { f, c: f.componentInstance, pending, api, show, close };
  }
  afterEach(() => TestBed.resetTestingModule());
  it('keeps an uncertain delete locked across closing until a successful fresh read', () => {
    const { c, api, pending } = setup();
    const read = vi.spyOn(api, 'getArticles');
    c.deleteArticle(7); c.confirmDelete();
    pending.error({ status: 0 });
    c.confirmDelete(); c.getArticles();
    expect(api.deleteArticle).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    c.cancelDelete(); c.deleteArticle(7);
    expect(c.pendingDelete()).toBeNull();
    read.mockReturnValueOnce(throwError(() => ({ status: 503 })));
    c.getArticles();
    expect(c.needsReview()).toBe(true);
    c.getArticles();
    expect(c.needsReview()).toBe(false);
    expect(api.deleteArticle).toHaveBeenCalledOnce();
  });
  it('requires confirmation and permits cancellation without a write', () => {
    const { f, c, api, show, close } = setup();
    c.deleteArticle(7);
    f.detectChanges();
    expect(show).toHaveBeenCalledOnce();
    expect(f.nativeElement.querySelector('dialog').textContent).toContain('Test article');
    expect(api.deleteArticle).not.toHaveBeenCalled();
    c.cancelDelete();
    c.confirmDelete();
    expect(close).toHaveBeenCalledOnce();
    expect(api.deleteArticle).not.toHaveBeenCalled();
    expect(c.articles()).toHaveLength(1);
  });
  it('submits once, blocks cancellation while pending and updates only after success', () => {
    const { f, c, api, pending, close } = setup();
    c.deleteArticle(7);
    c.confirmDelete();
    c.confirmDelete();
    const escape = new Event('cancel', { cancelable: true });
    c.cancelDelete(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(api.deleteArticle).toHaveBeenCalledExactlyOnceWith(7);
    expect(c.articles()).toHaveLength(1);
    pending.next({});
    f.detectChanges();
    expect(c.articles()).toHaveLength(0);
    expect(c.pendingDelete()).toBeNull();
    expect(f.nativeElement.querySelector('[role=status]').textContent).toContain('文章已刪除');
    expect(document.activeElement).toBe(f.nativeElement.querySelector('h2[tabindex]'));
  });
  it('retains data and confirmation when deletion fails, without automatic retry', () => {
    const { f, c, api, pending, close } = setup();
    c.deleteArticle(7);
    c.confirmDelete();
    pending.error({ error: { message: 'Failed request' } });
    f.detectChanges();
    expect(c.articles()).toHaveLength(1);
    expect(c.pendingDelete()?.id).toBe(7);
    expect(c.deleting()).toBe(false);
    expect(f.nativeElement.querySelector('dialog [role=alert]').textContent).toContain('Failed request');
    expect(close).not.toHaveBeenCalled();
    expect(api.deleteArticle).toHaveBeenCalledOnce();
  });
});
