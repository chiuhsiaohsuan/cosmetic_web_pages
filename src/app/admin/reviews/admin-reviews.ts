import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminReview, MaskedTerm, ProductReviewsApi, REASON_CODES, REASONS, ReasonCode, ReviewAction, ReviewStatus, STATUS_LABEL } from '../../services/product-reviews';
import { ReviewStars } from '../../shared/review-stars';
import { ReviewPhotos } from '../../shared/review-photos';

import { OrderNoPipe } from '../../shared/order-no';
/**
 * 後台 › 商品評論 (schema 062). Written reviews wait here until the text is approved (shown on the product page) or sent
 * back; an approved text can be hidden and shown again. Sending back and hiding need one of the reasons published in
 * 評論刊登規範 (never the score or a negative opinion). Stars count toward the score whatever happens here. The company
 * can answer a review. The member is told the result by an in-app notice.
 */
@Component({
  selector: 'app-admin-reviews',
  imports: [OrderNoPipe, DatePipe, FormsModule, RouterLink, ReviewStars, ReviewPhotos],
  templateUrl: './admin-reviews.html',
  styleUrl: './admin-reviews.css',
})
export class AdminReviews {
  private api = inject(ProductReviewsApi);
  readonly filters: ReviewStatus[] = ['pending', 'approved', 'rejected', 'hidden'];
  readonly label = STATUS_LABEL;
  readonly reasons = REASONS;
  readonly reasonCodes = REASON_CODES;
  status = signal<ReviewStatus>('pending');
  rows = signal<AdminReview[]>([]);
  counts = signal<Record<ReviewStatus, number>>({ pending: 0, approved: 0, rejected: 0, hidden: 0 });
  page = signal(1);
  pages = signal(1);
  loading = signal(true);
  busy = signal('');
  error = signal('');
  message = signal('');
  /** The row whose 退回 / 隱藏 / 回覆 box is open, the reason picked and what is typed in it. */
  open = signal<{ id: string; kind: 'reject' | 'hide' | 'reply' | 'mask' } | null>(null);
  /** 敏感字詞清單 and the word being typed into it. */
  terms = signal<MaskedTerm[]>([]);
  newTerm = '';
  reasonCode: ReasonCode | '' = '';
  text = '';
  constructor() { this.load(); this.loadTerms(); }
  loadTerms() { this.api.terms().subscribe({ next: (r) => this.terms.set(r.items), error: () => this.terms.set([]) }); }
  addTerm() {
    const term = this.newTerm.trim();
    if (!term) return;
    this.error.set(''); this.message.set('');
    this.api.addTerm(term).subscribe({
      next: (r) => { this.terms.set(r.items); this.newTerm = ''; this.message.set('已加入敏感字詞，商品頁的評論會以 * 顯示這個字詞。'); this.load(); },
      error: (e) => this.error.set(e?.error?.message || '字詞無法加入，請稍後再試'),
    });
  }
  removeTerm(t: MaskedTerm) {
    this.error.set(''); this.message.set('');
    this.api.removeTerm(t.id).subscribe({
      next: (r) => { this.terms.set(r.items); this.message.set('已移除「' + t.term + '」。'); this.load(); },
      error: (e) => this.error.set(e?.error?.message || '字詞無法移除，請稍後再試'),
    });
  }
  /** 遮蔽字詞: opens the box with the text selected in the review (if any) already filled in. */
  openMask(r: AdminReview) {
    const picked = (typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '').trim();
    this.open.set({ id: r.id, kind: 'mask' }); this.error.set('');
    this.text = picked && r.body.toLowerCase().includes(picked.toLowerCase()) && Array.from(picked).length <= 30 ? picked : '';
  }
  saveMask(r: AdminReview, terms: string[]) {
    this.busy.set(r.id); this.error.set(''); this.message.set('');
    this.api.mask(r.id, r.version, terms).subscribe({
      next: (x) => {
        this.busy.set(''); this.text = '';
        this.rows.set(this.rows().map((y) => (y.id === r.id ? { ...y, maskTerms: x.maskTerms, shownBody: x.shownBody, version: x.version } : y)));
        this.message.set('已更新遮蔽字詞。');
      },
      error: (e) => { this.busy.set(''); this.error.set(e?.error?.message || '遮蔽字詞無法儲存，請重新整理後再試'); },
    });
  }
  addMask(r: AdminReview) {
    const term = this.text.trim();
    if (!term) return this.error.set('請輸入或在心得中選取要遮蔽的字詞。');
    this.saveMask(r, [...(r.maskTerms ?? []).filter((t) => t !== term), term]);
  }
  unmask(r: AdminReview, term: string) { this.saveMask(r, (r.maskTerms ?? []).filter((t) => t !== term)); }
  show(status: ReviewStatus) { this.status.set(status); this.page.set(1); this.open.set(null); this.message.set(''); this.load(); }
  go(page: number) { this.page.set(page); this.load(); }
  load() {
    this.loading.set(true); this.error.set('');
    this.api.adminList(this.status(), this.page()).subscribe({
      next: (r) => { this.rows.set(r.items); this.counts.set(r.counts); this.pages.set(r.pages); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.rows.set([]); this.error.set(e?.error?.message || '商品評論暫時無法載入'); },
    });
  }
  edit(r: AdminReview, kind: 'reject' | 'hide' | 'reply' | 'mask') { this.open.set({ id: r.id, kind }); this.reasonCode = ''; this.text = kind === 'reply' ? r.reply ?? '' : ''; this.error.set(''); }
  reasonText(r: AdminReview) { return r.reasonCode ? REASONS[r.reasonCode] + (r.reasonNote ? '：' + r.reasonNote : '') : ''; }
  act(r: AdminReview, action: ReviewAction) {
    const needsReason = action === 'reject' || action === 'hide';
    if (needsReason && !this.reasonCode) return this.error.set('請選擇評論刊登規範中的理由；評分高低或負面意見不是退回或隱藏的理由。');
    this.busy.set(r.id); this.error.set(''); this.message.set('');
    this.api.decide(r.id, r.version, action, needsReason ? (this.reasonCode as ReasonCode) : undefined, needsReason ? this.text.trim() || undefined : undefined).subscribe({
      next: () => {
        this.busy.set(''); this.open.set(null); this.text = '';
        this.message.set({ approve: '已通過，心得已顯示在商品頁並通知會員。', reject: '已退回並通知會員。', hide: '已隱藏並通知會員；評分仍計入。', show: '已重新顯示。' }[action]);
        this.load();
      },
      error: (e) => { this.busy.set(''); this.error.set(e?.error?.message || '操作失敗，請重新整理後再試'); },
    });
  }
  saveReply(r: AdminReview) {
    this.busy.set(r.id); this.error.set(''); this.message.set('');
    this.api.reply(r.id, r.version, this.text).subscribe({
      next: (x) => {
        this.busy.set(''); this.open.set(null);
        this.rows.set(this.rows().map((y) => (y.id === r.id ? { ...y, reply: x.reply, version: x.version } : y)));
        this.message.set(x.reply ? '回覆已儲存，會顯示在評論下方。' : '已移除回覆。');
      },
      error: (e) => { this.busy.set(''); this.error.set(e?.error?.message || '回覆無法儲存，請重新整理後再試'); },
    });
  }
}
