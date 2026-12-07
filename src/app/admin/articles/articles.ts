import { fadingNotice } from '../admin-notice';
import { AdminState, adminReadError, adminWriteUncertain } from '../admin-state';
import { Component, OnInit, inject, signal, computed, ViewChild, ElementRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ArticleService, Article } from '../../services/admin-article';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';
@Component({
  selector: 'app-articles',
  imports: [AdminState, DatePipe, RouterLink],
  templateUrl: './articles.html',
  styleUrl: './articles.css',
})
export class AdminArticlesComponent implements OnInit {
  private articleService = inject(ArticleService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  environment = environment;

  articles = signal<Article[]>([]);
  loading = signal(false);
  error = signal('');
  needsReview = signal(false);
  failedImages = signal<number[]>([]);
  imageFailed(id: number) {
    this.failedImages.update((ids) => [...ids, id]);
  }
  clearFilters() {
    this.searchKeyword.set('');
    this.selectedCategory.set('');
    this.router.navigate([], { relativeTo: this.route, queryParams: { category: null } });
  }
  searchKeyword = signal('');
  selectedCategory = signal('');

  filteredArticles = computed(() => {
    const keyword = this.searchKeyword().trim().toLowerCase();

    const category = this.selectedCategory();

    return this.articles().filter((article) => {
      // 搜尋文章標題
      const matchKeyword = article.title.toLowerCase().includes(keyword);

      // 篩選分類
      const matchCategory = category === '' || article.category === category;

      // 搜尋 + 分類都符合
      return matchKeyword && matchCategory;
    });
  });

  ngOnInit(): void {
    this.route.queryParams.subscribe((params) => {
      this.selectedCategory.set(params['category'] ?? '');
    });

    this.getArticles();
  }

  getArticles(): void {
    if (this.loading() || this.deleting() || (this.needsReview() && this.pendingDelete())) return;
    this.loading.set(true);
    this.error.set('');

    this.articleService.getArticles().subscribe({
      next: (data) => {
        console.log('取得文章：', data);

        this.articles.set(data);
        this.needsReview.set(false);
        this.loading.set(false);
      },

      error: (error) => {
        this.loading.set(false);
        this.articles.set([]);
        this.error.set(adminReadError(error, '文章'));
      },
    });
  }
  onSearch(event: Event): void {
    const input = event.target as HTMLInputElement;

    this.searchKeyword.set(input.value);
  }
  onCategoryChange(event: Event): void {
    const select = event.target as HTMLSelectElement;

    this.selectedCategory.set(select.value);

    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { category: select.value || null },
    });
  }
  pendingDelete = signal<Article | null>(null);
  deleting = signal(false);
  deleteError = signal('');
  message = fadingNotice();
  @ViewChild('deleteDialog', { static: true }) private deleteDialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('listHeading', { static: true }) private listHeading!: ElementRef<HTMLElement>;
  deleteArticle(id: number) {
    if (this.deleting() || this.pendingDelete() || this.needsReview() || this.loading()) return;
    const article = this.articles().find(article => article.id === id);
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
    this.articleService.deleteArticle(article.id).subscribe({
      next: () => {
        this.articles.update(rows => rows.filter(row => row.id !== article.id));
        this.message.set('文章已刪除。');
        this.deleting.set(false);
        this.cancelDelete();
        this.listHeading.nativeElement.focus();
      },
      error: error => {
        this.deleting.set(false);
        this.needsReview.set(adminWriteUncertain(error));
        this.deleteError.set(this.needsReview()
          ? '刪除結果不明，請關閉確認視窗並重新讀取列表核對，不要重複提交。'
          : error.error?.message || '刪除失敗，請確認資料狀態後再試。');
      },
    });
  }
}
