import { fadingNotice } from '../admin-notice';
import { Component, inject, signal, ViewChild, ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AdminState, adminReadError } from '../admin-state';
import { finalize } from 'rxjs';
import { DatePipe } from '@angular/common';
import { NewsService, News } from '../../services/news';

@Component({
  selector: 'app-admin-news',
  imports: [FormsModule, AdminState, DatePipe],
  templateUrl: './admin-news.html',
  styleUrl: './admin-news.css',
})
export class AdminNews {
  private newsService = inject(NewsService);

  newsList = signal<News[]>([]);
  loading = signal(false);
  error = signal('');
  saving = signal(false);
  editorOpen = signal(false);
  formError = signal('');
  message = fadingNotice();
  needsReview = signal(false);
  readonly uncertainMessage = '操作結果不明，請關閉視窗並重新讀取列表核對，不要重複提交。';
  private writeError(error: any, fallback: string): string {
    if (error?.status === 0 || error?.error?.code === 'COMMIT_UNKNOWN') {
      this.needsReview.set(true);
      return this.uncertainMessage;
    }
    return fallback;
  }
  @ViewChild('newsDialog') set dialog(ref: ElementRef<HTMLDialogElement> | undefined) {
    if (ref)
      queueMicrotask(() => {
        if (ref.nativeElement.isConnected && !ref.nativeElement.open) ref.nativeElement.showModal();
      });
  }
  cancelEditor(event: Event) {
    if (this.saving()) event.preventDefault();
    else this.resetForm();
  }
  startCreate() {
    if (this.saving() || this.deleting() || this.pendingDelete() || this.needsReview() || this.loading()) return;
    this.resetForm();
    this.editorOpen.set(true);
  }

  isEditing = signal(false);

  editingId = signal<number | null>(null);

  newsDate = signal('');

  newsTitle = signal('');

  ngOnInit(): void {
    this.loadNews();
  }

  loadNews(): void {
    if (this.loading() || (this.needsReview() && (this.editorOpen() || this.pendingDelete()))) return;
    this.loading.set(true);
    this.error.set('');

    this.newsService.getNews().subscribe({
      next: (data) => {
        console.log('消息資料：', data);

        this.newsList.set(data);
        this.needsReview.set(false);
        this.loading.set(false);
      },

      error: (err) => {
        this.loading.set(false);
        this.newsList.set([]);
        this.error.set(adminReadError(err, '消息'));
      },
    });
  }

  saveNews(): void {
    if (this.saving() || this.deleting() || this.pendingDelete() || this.needsReview() || this.loading()) return;
    this.formError.set('');

    const date = this.newsDate();
    const title = this.newsTitle().trim();

    if (!date || !title) {
      this.formError.set('請填寫日期與非空白標題。');
      return;
    }

    this.saving.set(true);
    if (this.isEditing() && this.editingId() !== null) {
      this.newsService
        .updateNews(this.editingId()!, { date, title })
        .pipe(finalize(() => this.saving.set(false)))
        .subscribe({
          next: () => {
            this.message.set('消息已修改');
            this.loadNews();
            this.resetForm();
          },
          error: (err) => {
            console.error('修改消息失敗:', err);
            this.formError.set(this.writeError(err, '修改失敗，請確認資料後重試。'));
          },
        });
    } else {
      this.newsService
        .createNews({ date, title })
        .pipe(finalize(() => this.saving.set(false)))
        .subscribe({
          next: () => {
            this.message.set('消息已新增');
            this.loadNews();
            this.resetForm();
          },
          error: (err) => {
            console.error('新增消息失敗:', err);
            this.formError.set(this.writeError(err, '新增失敗，請確認資料後重試。'));
          },
        });
    }
  }

  editNews(news: News): void {
    if (this.saving() || this.deleting() || this.pendingDelete() || this.needsReview() || this.loading()) return;
    this.editorOpen.set(true);
    this.formError.set('');

    this.isEditing.set(true);

    this.editingId.set(news.id);

    this.newsDate.set(news.date);

    this.newsTitle.set(news.title);
  }

  pendingDelete = signal<News | null>(null);
  deleting = signal(false);
  deleteError = signal('');
  @ViewChild('deleteDialog', { static: true }) private deleteDialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('listHeading', { static: true }) private listHeading!: ElementRef<HTMLElement>;
  deleteNews(id: number) {
    if (this.saving() || this.editorOpen() || this.deleting() || this.pendingDelete() || this.needsReview() || this.loading()) return;
    const article = this.newsList().find(article => article.id === id);
    if (!article) return;
    this.deleteError.set('');
    this.message.set('');
    this.pendingDelete.set({ ...article });
    this.deleteDialog.nativeElement.showModal();
  }
  cancelDelete(event?: Event) {
    event?.preventDefault();
    if (this.deleting()) return;
    this.deleteDialog.nativeElement.close();
    this.pendingDelete.set(null);
    this.deleteError.set('');
  }
  confirmDelete() {
    const article = this.pendingDelete();
    if (!article || this.deleting() || this.needsReview() || this.loading()) return;
    this.deleting.set(true);
    this.deleteError.set('');
    this.newsService.deleteNews(article.id).subscribe({
      next: () => {
        this.newsList.update(rows => rows.filter(row => row.id !== article.id));
        this.message.set('消息已刪除。');
        this.deleting.set(false);
        this.cancelDelete();
        this.listHeading.nativeElement.focus();
      },
      error: error => {
        this.deleting.set(false);
        this.deleteError.set(this.writeError(error, error.error?.message || '刪除失敗，請確認資料狀態後再試。'));
      },
    });
  }

  resetForm(): void {
    this.editorOpen.set(false);
    this.formError.set('');

    this.isEditing.set(false);

    this.editingId.set(null);

    this.newsDate.set('');

    this.newsTitle.set('');
  }
}
