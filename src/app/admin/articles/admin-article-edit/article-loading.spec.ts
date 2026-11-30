import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { Subject, of } from 'rxjs';
import { AdminArticleEditComponent } from './admin-article-edit';
import { ArticleService } from '../../../services/admin-article';

describe('article edit loading and recovery', () => {
  const article = { id: 7, title: 'Title', description: 'Description', context: 'Content', category: 'trend', date: '2026-11-13T00:00:00Z', image: 'local.png' };
  function setup(id = '7') {
    const pending = new Subject<any>();
    const api = { getArticle: vi.fn().mockReturnValue(pending), updateArticle: vi.fn() };
    TestBed.configureTestingModule({ providers: [provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => id } } } },
      { provide: ArticleService, useValue: api },
    ] });
    const fixture = TestBed.createComponent(AdminArticleEditComponent);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, pending, api, navigate };
  }
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); });
  it('blocks saving while loading and recovers in place after a read failure', () => {
    const { fixture, component, pending, api, navigate } = setup();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    component.article.set(article);
    component.saveArticle();
    component.loadArticle();
    expect(api.updateArticle).not.toHaveBeenCalled();
    expect(api.getArticle).toHaveBeenCalledTimes(1);
    pending.error({ status: 503 });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    api.getArticle.mockReturnValue(of(article));
    fixture.nativeElement.querySelector('app-admin-state button').click();
    fixture.detectChanges();
    expect(component.loaded()).toBe(true);
    expect(component.article().date).toBe('2026-11-13');
    expect(fixture.nativeElement.querySelector('form')).toBeTruthy();
    component.article().title = 'Unsaved draft';
    component.loadArticle();
    expect(api.getArticle).toHaveBeenCalledTimes(2);
    expect(component.article().title).toBe('Unsaved draft');
  });
  it('rejects an invalid route before querying or saving', () => {
    const { component, api } = setup('invalid');
    component.saveArticle();
    expect(component.loadError()).toBeTruthy();
    expect(api.getArticle).not.toHaveBeenCalled();
    expect(api.updateArticle).not.toHaveBeenCalled();
  });
  it('does not expose a mismatched response as editable data', () => {
    const { fixture, component, pending } = setup();
    pending.next({ ...article, id: 8 });
    fixture.detectChanges();
    expect(component.loaded()).toBe(false);
    expect(component.loadError()).toBeTruthy();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
  });
});
