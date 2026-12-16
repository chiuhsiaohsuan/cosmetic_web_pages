import { Component, computed, input, output } from '@angular/core';

/** Shared presentation only; data loading and permissions stay with each page. */
@Component({
  selector: 'app-admin-state',
  template: `
    <div
      class="admin-state"
      [class.is-error]="kind() === 'error'"
      [attr.role]="kind() === 'error' ? 'alert' : 'status'"
    >
      @if (kind() === 'loading') {
        <span class="admin-spinner" aria-hidden="true"></span>
      } @else {
        <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M9 5h14l4 5v17H5V10l4-5ZM5 11h7l2 4h4l2-4h7M11 21h10" />
        </svg>
      }
      <h3>{{ title() }}</h3>
      <p>{{ detail() }}</p>
      @if (action()) {
        @if (isReload()) {
          <button type="button" class="secondary refresh-btn" (click)="activate.emit()" [attr.aria-label]="action()" [title]="action()">↻</button>
        } @else {
          <button type="button" class="secondary" (click)="activate.emit()">{{ action() }}</button>
        }
      }
    </div>
  `,
})
export class AdminState {
  kind = input<'loading' | 'error' | 'empty'>('empty');
  title = input('目前沒有資料');
  detail = input('');
  action = input('');
  activate = output<void>();
  /** Reload-type actions show only ↻ (site-wide, 2026-12-16); the words stay as its accessible name. */
  isReload = computed(() => /^(重新|更新)/.test(this.action()));
}

export function adminReadError(error: { status?: number }, label: string): string {
  if (error?.status === 401 || error?.status === 403)
    return '權限不足或登入已失效，請確認管理員身分後重新登入。';
  if (error?.status === 503) return `${label}服務尚未開放，請稍後再試。`;
  return `無法讀取${label}，請重試；此畫面不代表資料不存在。`;
}

export function adminWriteUncertain(error: { status?: number; error?: { code?: string } }): boolean {
  return error?.status === 0 || error?.error?.code === 'COMMIT_UNKNOWN';
}
