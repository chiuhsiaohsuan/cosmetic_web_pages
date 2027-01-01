import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

/** 點數活動 (schema 094): how the points are given. */
export type PointAutoIssue = 'none' | 'event' | 'referral_reward' | 'referral_welcome' | 'review_rating' | 'review_text';
export const POINT_AUTO_LABEL: Record<PointAutoIssue, string> = {
  none: '手動發放', event: '問卷獎勵', referral_reward: '推薦好友・推薦人', referral_welcome: '推薦好友・新會員',
  review_rating: '商品評論・評分', review_text: '商品評論・心得 / 照片',
};
export const POINT_GRANT_SOURCE_LABEL: Record<string, string> = {
  manual: '手動發放', survey: '問卷', referral_reward: '推薦好友・推薦人', referral_welcome: '推薦好友・新會員',
  review_rating: '商品評論・評分', review_text: '商品評論・心得 / 照片',
};
export interface PointCampaign {
  id: string; name: string; campaignTag: string; autoIssue: PointAutoIssue; points: number; startsAt: string; endsAt: string; noEnd: boolean;
  isEnabled: boolean; version: string; granted: number; grantedPoints: number;
}
export interface PointCampaignInput {
  name: string; campaignTag: string; autoIssue: PointAutoIssue; points: number | null; isEnabled: boolean;
  startsAt: string; endsAt?: string; noEnd?: boolean; version?: string;
}
export interface PointIssueResult { given: number; already: number; notFound: string[] }
export interface PointGrants {
  page: number; more: boolean; granted: number; grantedPoints: number;
  items: { source: string; points: number; createdAt: string; email: string; name: string | null }[];
}

/** 後台 › 行銷 › 點數活動. */
@Injectable({ providedIn: 'root' })
export class PointCampaignsApi {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/admin/point-campaigns`;
  list() { return this.http.get<{ ready: boolean; items: PointCampaign[] }>(this.base); }
  create(v: PointCampaignInput) { return this.http.post<{ id: string }>(this.base, v); }
  update(id: string, v: PointCampaignInput) { return this.http.put<{ id: string }>(`${this.base}/${id}`, v); }
  remove(id: string, version: string) { return this.http.delete<{ deleted: true }>(`${this.base}/${id}`, { params: { version } }); }
  issue(id: string, emails: string) { return this.http.post<PointIssueResult>(`${this.base}/${id}/issue`, { emails }); }
  issueToTier(id: string, tier: 'white' | 'blue' | 'red') { return this.http.post<PointIssueResult>(`${this.base}/${id}/issue`, { tier }); }
  grants(id: string, page = 1) { return this.http.get<PointGrants>(`${this.base}/${id}/grants`, { params: { page } }); }
}
