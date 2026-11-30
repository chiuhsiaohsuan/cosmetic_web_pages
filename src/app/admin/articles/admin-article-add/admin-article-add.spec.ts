import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AdminArticleAddComponent } from './admin-article-add';
import { ArticleService } from '../../../services/admin-article';
import { Router } from '@angular/router';
import { of, Subject } from 'rxjs';

describe('AdminArticleAddComponent', () => {
  let component: AdminArticleAddComponent;
  let fixture: ComponentFixture<AdminArticleAddComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [AdminArticleAddComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminArticleAddComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('unlocks the rendered submit button after an asynchronous failure and allows retry', async () => {
    const pending = new Subject<object>();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const save = vi.spyOn(TestBed.inject(ArticleService), 'addArticle')
      .mockReturnValueOnce(pending).mockReturnValueOnce(of({}));
    component.selectedFile = new File(['synthetic'], 'local.png', { type: 'image/png' });
    component.article = { title: 'Local', description: 'Local', context: 'Local', category: 'trend', date: '2026-10-17', image: '' };
    component.addArticle(); component.addArticle();
    await fixture.whenStable();
    expect(save).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('button[type="submit"]').disabled).toBe(true);
    pending.error({ error: { message: 'injected failure' } });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('injected failure');
    expect(fixture.nativeElement.querySelector('fieldset').disabled).toBe(false);
    expect(fixture.nativeElement.querySelector('button[type="submit"]').disabled).toBe(false);
    component.addArticle();
    expect(save).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
  it('rejects whitespace-only required content without making a request', () => {
    const save = vi.spyOn(TestBed.inject(ArticleService), 'addArticle');
    component.article.title = '   ';
    component.addArticle();
    expect(save).not.toHaveBeenCalled();
    expect(component.formError()).toBeTruthy();
    expect(component.submitting()).toBe(false);
  });
});
