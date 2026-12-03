import { Component, DestroyRef, inject, signal } from '@angular/core';
import { dialogs } from '../../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ArticleService } from '../../../services/admin-article';
import { adminWriteUncertain } from '../../admin-state';

@Component({
  selector: 'app-article-add',
  imports: [FormsModule, RouterLink],
  templateUrl: './admin-article-add.html',
  styleUrls: ['./admin-article-add.css', '../article-form.css']
})
export class AdminArticleAddComponent {
  private readonly dialog = dialogs;
  submitting = signal(false);
  formError = signal('');
  needsReview = signal(false);
  imageError = signal('');
  private previewCleanup = inject(DestroyRef).onDestroy(() => {
    if (this.imagePreview) URL.revokeObjectURL(this.imagePreview);
  });

  private articleService = inject(ArticleService);
  private router = inject(Router);

  selectedFile: File | null = null;
  imagePreview: string | null = null;

  article = {
    title: '',
    description: '',
    context:'',
    category: 'trend',
    date: '',
    image: ''
  };

  addArticle(): void {
    if (this.submitting() || this.needsReview()) return;
    this.formError.set('');
    if (![this.article.title, this.article.description, this.article.context, this.article.date].every(value => value.trim()) || !['trend', 'share'].includes(this.article.category)) {
      this.formError.set('請填寫標題、描述、內容、分類與發布日期。');
      return;
    }

    if (!this.selectedFile) {

      this.formError.set('請選擇文章圖片。');

      return;
    }

    this.submitting.set(true);
    this.articleService.addArticle(
      this.article.title,
      this.article.description,
      this.article.context,
      this.article.category,
      this.article.date,
      this.selectedFile
    )
    .subscribe({

      next: (res) => {
        this.submitting.set(false);

        console.log('新增文章成功:', res);

        void this.dialog.alert('文章新增成功');

        this.router.navigate(['/admin/articles']);

      },

      error: (err) => {
        this.submitting.set(false);

        console.error('新增文章失敗:', err);

        this.needsReview.set(adminWriteUncertain(err));
        this.formError.set(this.needsReview()
          ? '新增結果不明，請先返回文章管理核對，不要重複提交。'
          : err.error?.message || '文章新增失敗，請稍後再試。');

      }

    });

  }
  onFileSelected(event: Event): void {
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
    this.selectedFile = file;
    this.imagePreview = URL.createObjectURL(file);
    this.imageError.set('');
  }


}
