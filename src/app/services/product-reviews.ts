import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

/** 商品評論 (schema 062). */
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'hidden';
export interface PublicReview { id: string; rating: number; body: string; name: string; verified: boolean; createdAt: string; reply: string | null; repliedAt: string | null; photos?: string[]; }
/** count / average / stars: every review's stars; texts: written reviews shown on the page. */
export interface ReviewSummary { count: number; average: number | null; stars: number[]; texts: number; }
export interface ReviewPage { summary: ReviewSummary; page: number; pages: number; items: PublicReview[]; }
export interface MyReview { /** What the product page shows when some words are masked (*). */ shownBody?: string; id: string; rating: number; body: string | null; displayName: string | null; status: ReviewStatus; reason: string | null; reply: string | null; createdAt: string; version: string; photos?: string[]; }
export interface ReviewableItem { familyId: string; name: string; review: MyReview | null; }
/** 評論送點數 (schema 095): points a review sent now gives; null where no campaign runs. */
export interface ReviewRewards { rating: number | null; text: number | null; }
export interface ReviewInput { rating: number; body: string; displayName: string; }
export interface AdminReview {
  id: string; familyId: string; productName: string; slug: string; orderId: string; rating: number; body: string; displayName: string | null;
  status: ReviewStatus; reasonCode: ReasonCode | null; reasonNote: string | null; reply: string | null; createdAt: string; reviewedAt: string | null; version: string;
  photos?: string[];
  /** 敏感字遮蔽: words picked out of this review, and the text as the product page shows it. */
  maskTerms?: string[]; shownBody?: string;
}
export interface MaskedTerm { id: string; term: string; }
export interface AdminReviewPage { counts: Record<ReviewStatus, number>; page: number; pages: number; items: AdminReview[]; }
export type ReviewAction = 'approve' | 'reject' | 'hide' | 'show';

export const STATUS_LABEL: Record<ReviewStatus, string> = { pending: '待審核', approved: '已公開', rejected: '已退回', hidden: '已隱藏' };
/** 評論刊登規範: the only reasons a written review is sent back or hidden (mirrors backend product-reviews REASONS). */
export type ReasonCode = 'medical' | 'personal_data' | 'advertising' | 'abusive' | 'off_topic';
export const REASONS: Record<ReasonCode, string> = {
  medical: '含醫療效能或療效用語',
  personal_data: '含個人資料',
  advertising: '含廣告、推銷或外部連結',
  abusive: '含不當言論',
  off_topic: '與商品或使用經驗無關',
};
export const REASON_CODES = Object.keys(REASONS) as ReasonCode[];
export const BODY_MIN = 10, BODY_MAX = 500, NAME_MAX = 20;
/** 評論照片 (schema 074): at most this many pictures under a written review. */
export const PHOTO_MAX = 3;
/** Characters as the server (and MySQL) count them: an emoji is one. */
export const charCount = (s: string) => Array.from(s.trim()).length;

@Injectable({ providedIn: 'root' })
export class ProductReviewsApi {
  private http = inject(HttpClient);
  private base = environment.apiUrl;
  list(familyId: string, sort: string, page: number) {
    return this.http.get<ReviewPage>(`${this.base}/reviews/family/${familyId}`, { params: { sort, page } });
  }
  summaries(ids: string[]) {
    return this.http.get<{ items: { familyId: string; count: number; average: number }[] }>(`${this.base}/reviews/summary`, { params: { ids: ids.join(',') } });
  }
  mine(orderId: string) { return this.http.get<{ items: ReviewableItem[]; rewards?: ReviewRewards }>(`${this.base}/member/reviews/order/${orderId}`); }
  submit(orderId: string, familyId: string, v: ReviewInput) {
    return this.http.post<{ review: MyReview }>(`${this.base}/member/reviews`, { orderId, familyId, ...v });
  }
  edit(id: string, version: string, v: ReviewInput) { return this.http.put<{ review: MyReview }>(`${this.base}/member/reviews/${id}`, { version, ...v }); }
  addPhoto(id: string, version: string, file: File) {
    const form = new FormData();
    form.append('version', version);
    form.append('photo', file);
    return this.http.post<{ review: MyReview }>(`${this.base}/member/reviews/${id}/photos`, form);
  }
  removePhoto(id: string, photoId: string, version: string) {
    return this.http.delete<{ review: MyReview }>(`${this.base}/member/reviews/${id}/photos/${photoId}`, { params: { version } });
  }
  adminList(status: ReviewStatus, page: number) { return this.http.get<AdminReviewPage>(`${this.base}/admin/reviews`, { params: { status, page } }); }
  decide(id: string, version: string, action: ReviewAction, reasonCode?: ReasonCode, reasonNote?: string) {
    return this.http.post<{ id: string; status: ReviewStatus; version: string }>(`${this.base}/admin/reviews/${id}/decision`, { version, action, reasonCode, reasonNote });
  }
  /** 敏感字詞清單: words shown as * in every review on the product page. */
  terms() { return this.http.get<{ items: MaskedTerm[] }>(`${this.base}/admin/reviews/terms`); }
  addTerm(term: string) { return this.http.post<{ items: MaskedTerm[] }>(`${this.base}/admin/reviews/terms`, { term }); }
  removeTerm(id: string) { return this.http.delete<{ items: MaskedTerm[] }>(`${this.base}/admin/reviews/terms/${id}`); }
  /** The words of one review to show as * (replaces the earlier pick). */
  mask(id: string, version: string, terms: string[]) {
    return this.http.put<{ id: string; maskTerms: string[]; shownBody: string; version: string }>(`${this.base}/admin/reviews/${id}/mask`, { version, terms });
  }
  reply(id: string, version: string, reply: string) {
    return this.http.put<{ id: string; reply: string | null; version: string }>(`${this.base}/admin/reviews/${id}/reply`, { version, reply });
  }
}

/** 商品卡片: star summaries, fetched once per set of products shown and kept for the visit. */
@Injectable({ providedIn: 'root' })
export class ReviewSummaries {
  private api = inject(ProductReviewsApi);
  private known = new Set<string>();
  readonly byFamily = signal<Map<string, { count: number; average: number }>>(new Map());
  load(ids: string[]) {
    const todo = [...new Set(ids)].filter((id) => !this.known.has(id)).slice(0, 60);
    if (!todo.length) return;
    todo.forEach((id) => this.known.add(id));
    this.api.summaries(todo).subscribe({
      next: (r) => {
        if (!r.items.length) return;
        const next = new Map(this.byFamily());
        for (const x of r.items) next.set(x.familyId, { count: x.count, average: x.average });
        this.byFamily.set(next);
      },
      error: () => todo.forEach((id) => this.known.delete(id)), // decoration only: try again next time
    });
  }
}
