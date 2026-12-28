import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../enviroments/enviroment';

export interface ChatMessage { id: string; from: 'customer' | 'admin'; body: string; at: string; }
export interface ChatFaq { id: string; question: string; answer: string; sort?: number; }
export interface ChatSettings { available?: boolean; enabled: boolean; hours: string; note: string; faqs?: ChatFaq[]; }
export interface ChatThread { settings: ChatSettings; member: boolean; started: boolean; guestName: string | null; unread: number; messages: ChatMessage[]; }

export interface ChatInboxItem {
  id: string; member: boolean; userId: string | null; memberNo?: string | null; name: string; email: string; status: 'open' | 'closed';
  unread: number; lastFrom: 'customer' | 'admin' | null; preview: string; lastAt: string | null; createdAt: string;
}
export interface ChatTemplate { id: string; title: string; body: string; sort: number; }
export interface ChatMemberOrder { id: string; orderNo: string | null; total: string; orderStatus: string; paymentStatus: string; createdAt: string; item: string; itemCount: number; }
export interface ChatMemberContext { orderCount: number; orders: ChatMemberOrder[]; appointments: { id: string; orderId: string; orderNo: string | null; startsAt: string; service: string }[]; }
export type ChatFilter = 'waiting' | 'open' | 'closed' | 'all';
export interface ChatInbox { counts: Record<ChatFilter, number>; page: number; pages: number; items: ChatInboxItem[]; }

/** The guest's thread token (a member's thread follows the session). */
const TOKEN_KEY = 'cosmetic.chat.token';

/** 線上客服 (schema 076): the storefront window and 後台 › 線上客服. */
@Injectable({ providedIn: 'root' })
export class CustomerChatApi {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/chat`;
  private admin = `${environment.apiUrl}/admin/chat`;

  token(): string | null { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
  setToken(token: string | null) {
    try { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode: this tab only */ }
  }
  private headers(): HttpHeaders {
    const t = this.token();
    return t ? new HttpHeaders({ 'X-Chat-Token': t }) : new HttpHeaders();
  }

  settings(): Observable<ChatSettings> { return this.http.get<ChatSettings>(`${this.base}/settings`); }
  thread(after: string, read: boolean): Observable<ChatThread> {
    const params: Record<string, string> = { after };
    if (read) params['read'] = '1';
    return this.http.get<ChatThread>(`${this.base}/thread`, { params, headers: this.headers() });
  }
  start(name: string, email: string, website: string): Observable<{ token: string; guestName: string }> {
    return this.http.post<{ token: string; guestName: string }>(`${this.base}/start`, { name, email, website });
  }
  send(body: string): Observable<{ message: ChatMessage }> {
    return this.http.post<{ message: ChatMessage }>(`${this.base}/messages`, { body }, { headers: this.headers() });
  }

  inbox(status: ChatFilter, page: number, q: string): Observable<ChatInbox> {
    return this.http.get<ChatInbox>(this.admin, { params: { status, page, q } });
  }
  conversation(id: string, after: string): Observable<{ conversation: ChatInboxItem; messages: ChatMessage[]; member?: ChatMemberContext | null }> {
    return this.http.get<{ conversation: ChatInboxItem; messages: ChatMessage[]; member?: ChatMemberContext | null }>(`${this.admin}/${id}`, { params: { after } });
  }
  reply(id: string, body: string): Observable<{ message: ChatMessage }> {
    return this.http.post<{ message: ChatMessage }>(`${this.admin}/${id}/messages`, { body });
  }
  setStatus(id: string, status: 'open' | 'closed'): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`${this.admin}/${id}/status`, { status });
  }
  templates(): Observable<{ available: boolean; max: number; items: ChatTemplate[] }> {
    return this.http.get<{ available: boolean; max: number; items: ChatTemplate[] }>(`${this.admin}/templates`);
  }
  saveTemplate(t: { id?: string; title: string; body: string; sort: number }): Observable<{ item: ChatTemplate }> {
    const body = { title: t.title, body: t.body, sort: t.sort };
    return t.id ? this.http.put<{ item: ChatTemplate }>(`${this.admin}/templates/${t.id}`, body) : this.http.post<{ item: ChatTemplate }>(`${this.admin}/templates`, body);
  }
  deleteTemplate(id: string): Observable<{ deleted: boolean }> { return this.http.delete<{ deleted: boolean }>(`${this.admin}/templates/${id}`); }
  faqs(): Observable<{ available: boolean; max: number; items: ChatFaq[] }> {
    return this.http.get<{ available: boolean; max: number; items: ChatFaq[] }>(`${this.admin}/faqs`);
  }
  saveFaq(f: { id?: string; question: string; answer: string; sort: number }): Observable<{ item: ChatFaq }> {
    const body = { question: f.question, answer: f.answer, sort: f.sort };
    return f.id ? this.http.put<{ item: ChatFaq }>(`${this.admin}/faqs/${f.id}`, body) : this.http.post<{ item: ChatFaq }>(`${this.admin}/faqs`, body);
  }
  deleteFaq(id: string): Observable<{ deleted: boolean }> { return this.http.delete<{ deleted: boolean }>(`${this.admin}/faqs/${id}`); }
  adminSettings(): Observable<ChatSettings> { return this.http.get<ChatSettings>(`${this.admin}/settings`); }
  saveSettings(s: { enabled: boolean; hours: string; note: string }): Observable<ChatSettings> {
    return this.http.put<ChatSettings>(`${this.admin}/settings`, s);
  }
}
