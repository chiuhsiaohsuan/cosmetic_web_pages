import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { AdminNews } from './admin-news';
import { NewsService } from '../../services/news';

describe.each(['create', 'update', 'delete'] as const)('news %s uncertain result', kind => {
  afterEach(() => TestBed.resetTestingModule());
  it('blocks resubmission and reopening until the dialog closes and a fresh read succeeds', () => {
    const item = { id: 7, title: 'Synthetic', date: '2026-11-13' };
    const result = new Subject<any>();
    const write = vi.fn().mockReturnValue(result);
    const get = vi.fn().mockReturnValue(of([item]));
    TestBed.configureTestingModule({ providers: [{ provide: NewsService, useValue: {
      getNews: get, createNews: write, updateNews: write, deleteNews: write,
    } }] });
    const f = TestBed.createComponent(AdminNews);
    f.detectChanges();
    const c = f.componentInstance;
    const dialog = f.nativeElement.querySelector('dialog');
    Object.defineProperty(dialog, 'showModal', { value: vi.fn() });
    Object.defineProperty(dialog, 'close', { value: vi.fn() });
    if (kind === 'delete') c.deleteNews(7);
    else {
      if (kind === 'create') c.startCreate(); else c.editNews(item);
      c.newsTitle.set('Draft title'); c.newsDate.set(item.date);
    }
    const submit = () => kind === 'delete' ? c.confirmDelete() : c.saveNews();
    submit();
    result.error(kind === 'update' ? { status: 503, error: { code: 'COMMIT_UNKNOWN' } } : { status: 0 });
    expect(c.needsReview()).toBe(true);
    if (kind !== 'delete') expect(c.newsTitle()).toBe('Draft title');
    submit();
    expect(write).toHaveBeenCalledOnce();
    c.loadNews();
    expect(get).toHaveBeenCalledOnce();
    if (kind === 'delete') c.cancelDelete(); else c.resetForm();
    c.startCreate(); c.editNews(item); c.deleteNews(7);
    expect(c.editorOpen()).toBe(false);
    expect(c.pendingDelete()).toBeNull();
    get.mockReturnValueOnce(throwError(() => ({ status: 503 })));
    c.loadNews();
    expect(c.needsReview()).toBe(true);
    c.loadNews();
    expect(c.needsReview()).toBe(false);
    c.startCreate();
    expect(c.editorOpen()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });
});
