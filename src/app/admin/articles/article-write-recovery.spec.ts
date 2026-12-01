import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { ArticleService } from '../../services/admin-article';
import { AdminArticleAddComponent } from './admin-article-add/admin-article-add';
import { AdminArticleEditComponent } from './admin-article-edit/admin-article-edit';

describe.each(['add', 'edit'])('article %s uncertain write', kind => {
  afterEach(() => TestBed.resetTestingModule());
  it.each([{ status: 0 }, { status: 503, error: { code: 'COMMIT_UNKNOWN' } }])('blocks resubmission and preserves the draft for %j', error => {
    const pending = new Subject<any>();
    const write = vi.fn().mockReturnValue(pending);
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ArticleService, useValue: { addArticle: write, updateArticle: write } }] });
    const component = kind === 'add'
      ? TestBed.createComponent(AdminArticleAddComponent).componentInstance
      : TestBed.createComponent(AdminArticleEditComponent).componentInstance;
    const draft = { id: 7, title: 'Draft', description: 'Description', context: 'Content', category: 'trend', date: '2026-11-13', image: '' };
    const file = new File(['synthetic'], 'local.png', { type: 'image/png' });
    if (component instanceof AdminArticleAddComponent) { component.article = draft; component.selectedFile = file; }
    else { component.article.set(draft); component.loaded.set(true); component.articleId = 7; component.selectedImage = file; }
    const submit = () => component instanceof AdminArticleAddComponent ? component.addArticle() : component.saveArticle();
    submit();
    pending.error(error);
    submit();
    expect(write).toHaveBeenCalledOnce();
    expect(component.needsReview()).toBe(true);
    expect(component.formError()).toContain('不要重複提交');
    expect(component.submitting()).toBe(false);
    if (component instanceof AdminArticleAddComponent) {
      expect(component.article.title).toBe('Draft'); expect(component.selectedFile).toBe(file);
    } else { expect(component.article().title).toBe('Draft'); expect(component.selectedImage).toBe(file); }
  });
});
