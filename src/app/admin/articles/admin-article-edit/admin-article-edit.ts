import { Component, DestroyRef, inject, signal } from '@angular/core';
import { dialogs } from '../../../shared/dialog';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ArticleService, Article } from '../../../services/admin-article';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../enviroments/enviroment';
import { AdminState, adminReadError, adminWriteUncertain } from '../../admin-state';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { take, timeout, throwIfEmpty } from 'rxjs';
import { Location } from '@angular/common';

@Component({
  selector: 'app-article-edit',
  imports: [FormsModule, AdminState, RouterLink],
  templateUrl: './admin-article-edit.html',
  styleUrls: ['./admin-article-edit.css', '../article-form.css'],
})
export class AdminArticleEditComponent {
  private readonly dialog = dialogs;
  submitting = signal(false);
  loading = signal(false);
  loaded = signal(false);
  loadError = signal('');
  private destroyRef = inject(DestroyRef);
  formError = signal('');
  needsReview = signal(false);
  imageError = signal('');
  private previewCleanup = inject(DestroyRef).onDestroy(() => {
    if (this.imagePreview) URL.revokeObjectURL(this.imagePreview);
  });

  private route = inject(ActivatedRoute);
  private articleService = inject(ArticleService);
  private router = inject(Router);
  private location = inject(Location);

  environment = environment;

  articleId!: number;

  selectedImage: File | null = null;

  article = signal<Article>({
    id: 0,
    title: '',
    description: '',
    context: '',
    category: '',
    date: '',
    image: ''
  });


  ngOnInit(): void {

    this.articleId = Number(
      this.route.snapshot.paramMap.get('id')
    );

    console.log('文章 ID:', this.articleId);

    this.loadArticle();
  }


  loadArticle(): void {
    if (this.loading() || this.submitting() || this.loaded()) return;
    if (!Number.isSafeInteger(this.articleId) || this.articleId < 1) {
      this.loadError.set('文章編號無效，請返回文章管理重新選擇。');
      return;
    }
    this.loading.set(true);
    this.loadError.set('');
    this.articleService.getArticle(this.articleId)
      .pipe(timeout(15000), take(1), throwIfEmpty(), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: data => {
          this.loading.set(false);
          if (!data || Number(data.id) !== this.articleId || typeof data.date !== 'string') {
            this.loadError.set(adminReadError({}, '文章'));
            return;
          }
          this.article.set({ ...data, date: data.date.split('T')[0] });
          this.loaded.set(true);
        },
        error: error => {
          this.loading.set(false);
          this.loadError.set(adminReadError(error, '文章'));
        },
      });
  }
  imagePreview: string | null = null;
  selectedFile: File | null = null;

  onImageSelected(event: Event): void {
    if (this.submitting() || this.needsReview()) return;
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size === 0) {
      this.imageError.set('請選擇非空白的 PNG、JPEG 或 WebP 圖片。');
      input.value = '';
      return;
    }
    if (this.imagePreview) URL.revokeObjectURL(this.imagePreview);
    this.selectedImage = file;
    this.imagePreview = URL.createObjectURL(file);
    this.imageError.set('');
  }

  saveArticle(): void {
    if (this.submitting() || this.loading() || !this.loaded() || this.needsReview()) return;
    this.formError.set('');
    const draft = this.article();
    if (![draft.title, draft.description, draft.context, draft.date].every(value => value?.trim()) || !['trend', 'share'].includes(draft.category)) {
      this.formError.set('請填寫標題、描述、內容、分類與發布日期。');
      return;
    }
    this.submitting.set(true);

    const article = this.article();

    console.log('準備更新文章:', article);

    this.articleService
      .updateArticle(
        this.articleId,
        article.title,
        article.description,
        article.context,
        article.category,
        article.date,
        this.selectedImage ?? undefined
      )
      .subscribe({

        next: (res) => {
          this.submitting.set(false);

          console.log('文章更新成功:', res);

          void this.dialog.alert('文章更新成功');

          this.router.navigate(['/admin/articles']);

        },

        error: (err) => {
          this.submitting.set(false);

          console.error('文章更新失敗:', err);

          this.needsReview.set(adminWriteUncertain(err));
          this.formError.set(this.needsReview()
            ? '儲存結果不明，請先返回文章管理核對，不要重複提交。'
            : err.error?.message || '文章更新失敗，請稍後再試。');

        }

      });

  }

  goBack(): void {
    if (this.submitting()) return;
    this.location.back();
  }
}
